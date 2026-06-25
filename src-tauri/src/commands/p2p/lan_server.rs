// Copyright (c) 2026 Doug Trier / Trier OS. All Rights Reserved.

//! LAN SDP HTTP server for the low-latency P2P fast path.
//!
//! When both peers are on the same LAN, SDP offer/answer can be exchanged
//! directly via TCP instead of routing through relays. Keep this deliberately
//! small, bounded, and strict: the listener accepts only the two SDP exchange
//! routes and closes every connection after one request.

use std::collections::HashMap;
#[cfg(not(test))]
use std::net::{IpAddr, UdpSocket};
use std::sync::Arc;
use std::time::Duration;
use tauri::State;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::{Mutex, Semaphore};

use crate::commands::p2p::session::{INVITE_CODE_ENTROPY_BITS, INVITE_CODE_LEN};

const LAN_SDP_MAX_CONNECTIONS: usize = 16;
const LAN_SDP_MAX_HEADER_BYTES: usize = 8 * 1024;
const LAN_SDP_MAX_BODY_BYTES: usize = 128 * 1024;
const LAN_SDP_ACCEPTED_METHODS: [&str; 2] = ["GET", "POST"];
const LAN_SDP_AUTH_TOKEN_HEX_LEN: usize = 32; // 128-bit truncated HMAC-SHA256
#[cfg(not(test))]
const LAN_SDP_INTERFACE_PROBE: &str = "224.0.0.251:5353";

fn lan_sdp_io_timeout() -> Duration {
    #[cfg(test)]
    {
        Duration::from_millis(200)
    }
    #[cfg(not(test))]
    {
        Duration::from_secs(3)
    }
}

pub struct LanSdpState {
    pub port: u16,
    pub offers: HashMap<String, String>,
    pub answers: HashMap<String, String>,
}

impl LanSdpState {
    pub fn new() -> Self {
        Self {
            port: 0,
            offers: HashMap::new(),
            answers: HashMap::new(),
        }
    }
}

fn choose_lan_sdp_bind_addr() -> String {
    #[cfg(test)]
    {
        "127.0.0.1:0".to_string()
    }

    #[cfg(not(test))]
    {
        // LAN direct exchange is an intended feature. Bind to one discovered local
        // interface instead of every interface; fall back to loopback if no LAN route
        // can be identified rather than exposing an all-interface listener.
        UdpSocket::bind("0.0.0.0:0")
            .and_then(|socket| {
                socket.connect(LAN_SDP_INTERFACE_PROBE)?;
                socket.local_addr()
            })
            .ok()
            .and_then(|addr| match addr.ip() {
                IpAddr::V4(ip) if !ip.is_loopback() && !ip.is_unspecified() => {
                    Some(format!("{ip}:0"))
                }
                _ => None,
            })
            .unwrap_or_else(|| "127.0.0.1:0".to_string())
    }
}

/// Start the LAN SDP HTTP server on a random port.
/// Stores the bound port in state. Called once at app startup from lib.rs.
pub async fn start_lan_sdp_server(state: Arc<Mutex<LanSdpState>>) -> Result<u16, String> {
    let bind_addr = choose_lan_sdp_bind_addr();
    let listener = TcpListener::bind(&bind_addr)
        .await
        .map_err(|e| format!("Cannot start LAN SDP server on {bind_addr}: {e}"))?;

    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    state.lock().await.port = port;

    let state_task = Arc::clone(&state);
    let permits = Arc::new(Semaphore::new(LAN_SDP_MAX_CONNECTIONS));
    tokio::spawn(async move {
        loop {
            match listener.accept().await {
                Ok((mut stream, _addr)) => match Arc::clone(&permits).try_acquire_owned() {
                    Ok(permit) => {
                        let s = Arc::clone(&state_task);
                        tokio::spawn(async move {
                            let _permit = permit;
                            handle_lan_connection(stream, s).await;
                        });
                    }
                    Err(_) => {
                        tokio::spawn(async move {
                            let _ = write_lan_response(
                                &mut stream,
                                503,
                                "Service Unavailable",
                                Some("text/plain; charset=utf-8"),
                                b"LAN SDP connection limit reached",
                            )
                            .await;
                        });
                    }
                },
                Err(_) => break,
            }
        }
    });

    Ok(port)
}

#[derive(Debug)]
struct LanHttpError {
    status: u16,
    reason: &'static str,
    message: String,
}

impl LanHttpError {
    fn new(status: u16, reason: &'static str, message: impl Into<String>) -> Self {
        Self {
            status,
            reason,
            message: message.into(),
        }
    }
}

#[derive(Debug)]
struct LanHttpRequest {
    method: String,
    path: String,
    body: Vec<u8>,
}

#[derive(Debug)]
struct LanHttpResponse {
    status: u16,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

async fn handle_lan_connection(mut stream: tokio::net::TcpStream, state: Arc<Mutex<LanSdpState>>) {
    let request = match read_lan_http_request(&mut stream).await {
        Ok(request) => request,
        Err(err) => {
            let _ = write_lan_response(
                &mut stream,
                err.status,
                err.reason,
                Some("text/plain; charset=utf-8"),
                err.message.as_bytes(),
            )
            .await;
            return;
        }
    };

    match request.method.as_str() {
        "GET" => match invite_code_from_offer_path(&request.path) {
            Ok(code) => {
                let guard = state.lock().await;
                if let Some(sdp) = guard.offers.get(&code) {
                    let escaped = serde_json::to_string(sdp).unwrap_or_default();
                    let body = format!("{{\"sdp\":{}}}", escaped);
                    let _ = write_lan_response(
                        &mut stream,
                        200,
                        "OK",
                        Some("application/json"),
                        body.as_bytes(),
                    )
                    .await;
                } else {
                    let _ = write_lan_response(&mut stream, 404, "Not Found", None, b"").await;
                }
            }
            Err(err) => {
                let _ = write_lan_response(
                    &mut stream,
                    err.status,
                    err.reason,
                    Some("text/plain; charset=utf-8"),
                    err.message.as_bytes(),
                )
                .await;
            }
        },
        "POST" => match invite_code_from_answer_path(&request.path) {
            Ok(code) => {
                let answer = match String::from_utf8(request.body) {
                    Ok(answer) => answer,
                    Err(_) => {
                        let _ = write_lan_response(
                            &mut stream,
                            400,
                            "Bad Request",
                            Some("text/plain; charset=utf-8"),
                            b"SDP answer must be UTF-8 text",
                        )
                        .await;
                        return;
                    }
                };
                if let Err(err) = validate_sdp_payload(&answer, "SDP answer") {
                    let _ = write_lan_response(
                        &mut stream,
                        400,
                        "Bad Request",
                        Some("text/plain; charset=utf-8"),
                        err.as_bytes(),
                    )
                    .await;
                    return;
                }

                let mut guard = state.lock().await;
                if !guard.offers.contains_key(&code) {
                    let _ = write_lan_response(&mut stream, 404, "Not Found", None, b"").await;
                    return;
                }
                guard.answers.insert(code, answer);
                let _ = write_lan_response(&mut stream, 200, "OK", None, b"").await;
            }
            Err(err) => {
                let _ = write_lan_response(
                    &mut stream,
                    err.status,
                    err.reason,
                    Some("text/plain; charset=utf-8"),
                    err.message.as_bytes(),
                )
                .await;
            }
        },
        _ => {
            let _ = write_lan_response(
                &mut stream,
                405,
                "Method Not Allowed",
                Some("text/plain; charset=utf-8"),
                b"LAN SDP accepts only GET and POST",
            )
            .await;
        }
    }
}

async fn read_lan_http_request(
    stream: &mut tokio::net::TcpStream,
) -> Result<LanHttpRequest, LanHttpError> {
    tokio::time::timeout(lan_sdp_io_timeout(), read_lan_http_request_inner(stream))
        .await
        .unwrap_or_else(|_| {
            Err(LanHttpError::new(
                408,
                "Request Timeout",
                "Timed out waiting for a complete LAN SDP request",
            ))
        })
}

async fn read_lan_http_request_inner(
    stream: &mut tokio::net::TcpStream,
) -> Result<LanHttpRequest, LanHttpError> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 1024];
    let header_end = loop {
        if buf.len() > LAN_SDP_MAX_HEADER_BYTES {
            return Err(LanHttpError::new(
                431,
                "Request Header Fields Too Large",
                "LAN SDP request headers are too large",
            ));
        }
        if let Some(idx) = find_header_end(&buf) {
            break idx;
        }

        let n = stream
            .read(&mut chunk)
            .await
            .map_err(|e| LanHttpError::new(400, "Bad Request", format!("Read failed: {e}")))?;
        if n == 0 {
            return Err(LanHttpError::new(
                400,
                "Bad Request",
                "Connection closed before headers completed",
            ));
        }
        buf.extend_from_slice(&chunk[..n]);
    };

    let (method, path, headers) = parse_lan_http_head(&buf[..header_end - 4])?;
    let content_length = parse_content_length(&headers)?;
    match method.as_str() {
        "GET" => {
            if content_length.unwrap_or(0) != 0 {
                return Err(LanHttpError::new(
                    400,
                    "Bad Request",
                    "GET requests must not include a body",
                ));
            }
        }
        "POST" => {
            if content_length.is_none() {
                return Err(LanHttpError::new(
                    411,
                    "Length Required",
                    "POST requests must include Content-Length",
                ));
            }
        }
        _ => {
            return Err(LanHttpError::new(
                405,
                "Method Not Allowed",
                "LAN SDP accepts only GET and POST",
            ));
        }
    }

    let content_length = content_length.unwrap_or(0);
    if content_length > LAN_SDP_MAX_BODY_BYTES {
        return Err(LanHttpError::new(
            413,
            "Payload Too Large",
            "LAN SDP request body is too large",
        ));
    }

    let total_needed = header_end + content_length;
    while buf.len() < total_needed {
        let n = stream
            .read(&mut chunk)
            .await
            .map_err(|e| LanHttpError::new(400, "Bad Request", format!("Read failed: {e}")))?;
        if n == 0 {
            return Err(LanHttpError::new(
                400,
                "Bad Request",
                "Connection closed before declared body completed",
            ));
        }
        buf.extend_from_slice(&chunk[..n]);
        if buf.len().saturating_sub(header_end) > LAN_SDP_MAX_BODY_BYTES {
            return Err(LanHttpError::new(
                413,
                "Payload Too Large",
                "LAN SDP request body is too large",
            ));
        }
    }

    if buf.len() > total_needed {
        return Err(LanHttpError::new(
            400,
            "Bad Request",
            "Request contains bytes after declared Content-Length",
        ));
    }

    Ok(LanHttpRequest {
        method,
        path,
        body: buf[header_end..total_needed].to_vec(),
    })
}

fn parse_lan_http_head(
    head: &[u8],
) -> Result<(String, String, HashMap<String, String>), LanHttpError> {
    let text = std::str::from_utf8(head).map_err(|_| {
        LanHttpError::new(
            400,
            "Bad Request",
            "LAN SDP request headers must be UTF-8/ASCII text",
        )
    })?;
    let mut lines = text.split("\r\n");
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("").to_string();
    let path = parts.next().unwrap_or("").to_string();
    let version = parts.next().unwrap_or("");
    if method.is_empty() || path.is_empty() || version != "HTTP/1.1" || parts.next().is_some() {
        return Err(LanHttpError::new(
            400,
            "Bad Request",
            "Malformed LAN SDP request line",
        ));
    }
    if !LAN_SDP_ACCEPTED_METHODS.contains(&method.as_str()) {
        return Err(LanHttpError::new(
            405,
            "Method Not Allowed",
            "LAN SDP accepts only GET and POST",
        ));
    }

    let mut headers = HashMap::new();
    for line in lines {
        if line.is_empty() {
            continue;
        }
        let Some((name, value)) = line.split_once(':') else {
            return Err(LanHttpError::new(
                400,
                "Bad Request",
                "Malformed LAN SDP header",
            ));
        };
        let key = name.trim().to_ascii_lowercase();
        if key.is_empty() || headers.contains_key(&key) {
            return Err(LanHttpError::new(
                400,
                "Bad Request",
                "Malformed or duplicate LAN SDP header",
            ));
        }
        headers.insert(key, value.trim().to_string());
    }
    Ok((method, path, headers))
}

fn parse_content_length(headers: &HashMap<String, String>) -> Result<Option<usize>, LanHttpError> {
    headers
        .get("content-length")
        .map(|value| {
            value
                .parse::<usize>()
                .map_err(|_| LanHttpError::new(400, "Bad Request", "Invalid Content-Length header"))
        })
        .transpose()
}

async fn read_lan_http_response(
    stream: &mut tokio::net::TcpStream,
) -> Result<LanHttpResponse, String> {
    tokio::time::timeout(lan_sdp_io_timeout(), read_lan_http_response_inner(stream))
        .await
        .map_err(|_| "Timed out waiting for LAN peer response".to_string())?
}

async fn read_lan_http_response_inner(
    stream: &mut tokio::net::TcpStream,
) -> Result<LanHttpResponse, String> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 1024];
    let header_end = loop {
        if buf.len() > LAN_SDP_MAX_HEADER_BYTES {
            return Err("LAN peer response headers are too large".to_string());
        }
        if let Some(idx) = find_header_end(&buf) {
            break idx;
        }
        let n = stream.read(&mut chunk).await.map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("LAN peer closed before response headers completed".to_string());
        }
        buf.extend_from_slice(&chunk[..n]);
    };

    let (status, headers) = parse_lan_http_response_head(&buf[..header_end - 4])?;
    let content_length = parse_response_content_length(&headers)?;
    if content_length > LAN_SDP_MAX_BODY_BYTES {
        return Err("LAN peer response body is too large".to_string());
    }

    let total_needed = header_end + content_length;
    while buf.len() < total_needed {
        let n = stream.read(&mut chunk).await.map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("LAN peer closed before declared response body completed".to_string());
        }
        buf.extend_from_slice(&chunk[..n]);
        if buf.len().saturating_sub(header_end) > LAN_SDP_MAX_BODY_BYTES {
            return Err("LAN peer response body is too large".to_string());
        }
    }

    if buf.len() > total_needed {
        return Err("LAN peer response contains bytes after declared Content-Length".to_string());
    }

    Ok(LanHttpResponse {
        status,
        headers,
        body: buf[header_end..total_needed].to_vec(),
    })
}

fn parse_lan_http_response_head(head: &[u8]) -> Result<(u16, HashMap<String, String>), String> {
    let text = std::str::from_utf8(head)
        .map_err(|_| "LAN peer response headers must be UTF-8/ASCII text".to_string())?;
    let mut lines = text.split("\r\n");
    let status_line = lines.next().unwrap_or("");
    let mut parts = status_line.split_whitespace();
    let version = parts.next().unwrap_or("");
    let status = parts
        .next()
        .ok_or_else(|| "Malformed LAN peer status line".to_string())?
        .parse::<u16>()
        .map_err(|_| "Malformed LAN peer status code".to_string())?;
    if version != "HTTP/1.1" {
        return Err("LAN peer response must be HTTP/1.1".to_string());
    }

    let mut headers = HashMap::new();
    for line in lines {
        if line.is_empty() {
            continue;
        }
        let Some((name, value)) = line.split_once(':') else {
            return Err("Malformed LAN peer response header".to_string());
        };
        let key = name.trim().to_ascii_lowercase();
        if key.is_empty() || headers.contains_key(&key) {
            return Err("Malformed or duplicate LAN peer response header".to_string());
        }
        headers.insert(key, value.trim().to_string());
    }
    Ok((status, headers))
}

fn parse_response_content_length(headers: &HashMap<String, String>) -> Result<usize, String> {
    headers
        .get("content-length")
        .ok_or_else(|| "LAN peer response missing Content-Length".to_string())?
        .parse::<usize>()
        .map_err(|_| "Invalid LAN peer Content-Length".to_string())
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n").map(|i| i + 4)
}

fn normalize_invite_code(code: &str) -> Result<String, String> {
    let trimmed = code.trim();
    debug_assert!(INVITE_CODE_ENTROPY_BITS >= 64);
    // Invite codes are 12 alphanumeric characters: ~71 bits of entropy.
    // LAN SDP paths also require a purpose-bound 128-bit truncated HMAC-SHA256
    // token derived from the code, so learning the random port alone is not
    // enough to fetch offers or post answers.
    if trimmed.len() != INVITE_CODE_LEN || !trimmed.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return Err(format!(
            "Invite code must be exactly {INVITE_CODE_LEN} ASCII alphanumeric characters"
        ));
    }
    Ok(trimmed.to_ascii_uppercase())
}

fn hmac_sha256_hex(key: &[u8], data: &[u8]) -> String {
    use sha2::{Digest, Sha256};

    let mut key_block = [0u8; 64];
    if key.len() > key_block.len() {
        let digest = Sha256::digest(key);
        key_block[..digest.len()].copy_from_slice(&digest);
    } else {
        key_block[..key.len()].copy_from_slice(key);
    }

    let mut inner_key = [0x36u8; 64];
    let mut outer_key = [0x5cu8; 64];
    for idx in 0..key_block.len() {
        inner_key[idx] ^= key_block[idx];
        outer_key[idx] ^= key_block[idx];
    }

    let mut inner = Sha256::new();
    inner.update(inner_key);
    inner.update(data);
    let inner_digest = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(outer_key);
    outer.update(inner_digest);
    hex::encode(outer.finalize())
}

fn lan_auth_token(invite_code: &str, purpose: &str) -> String {
    let data = format!("more-ai-lan-sdp:{purpose}:v1");
    let full = hmac_sha256_hex(invite_code.as_bytes(), data.as_bytes());
    full[..LAN_SDP_AUTH_TOKEN_HEX_LEN].to_string()
}

fn extract_lan_auth_token<'a>(path: &'a str) -> Result<(&'a str, &'a str), LanHttpError> {
    if path.contains('#') {
        return Err(LanHttpError::new(
            400,
            "Bad Request",
            "LAN SDP path must not contain fragments",
        ));
    }
    let Some((base_path, query)) = path.split_once('?') else {
        return Err(LanHttpError::new(
            401,
            "Unauthorized",
            "LAN SDP auth token is required",
        ));
    };
    if query.contains('&') {
        return Err(LanHttpError::new(
            400,
            "Bad Request",
            "LAN SDP auth query is malformed",
        ));
    }
    let Some(token) = query.strip_prefix("t=") else {
        return Err(LanHttpError::new(
            401,
            "Unauthorized",
            "LAN SDP auth token is required",
        ));
    };
    if token.len() != LAN_SDP_AUTH_TOKEN_HEX_LEN || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(LanHttpError::new(
            401,
            "Unauthorized",
            "LAN SDP auth token is malformed",
        ));
    }
    Ok((base_path, token))
}

fn validate_lan_auth_token(
    invite_code: &str,
    purpose: &str,
    token: &str,
) -> Result<(), LanHttpError> {
    let expected = lan_auth_token(invite_code, purpose);
    if expected.eq_ignore_ascii_case(token) {
        Ok(())
    } else {
        Err(LanHttpError::new(
            401,
            "Unauthorized",
            "LAN SDP auth token is invalid",
        ))
    }
}

fn invite_code_from_offer_path(path: &str) -> Result<String, LanHttpError> {
    let (path, token) = extract_lan_auth_token(path)?;
    let Some(code) = path.strip_prefix("/invite/") else {
        return Err(LanHttpError::new(404, "Not Found", "Unknown LAN SDP path"));
    };
    if code.contains('/') || code.contains('?') || code.contains('#') {
        return Err(LanHttpError::new(
            400,
            "Bad Request",
            "Malformed invite path",
        ));
    }
    let code = normalize_invite_code(code).map_err(|e| LanHttpError::new(400, "Bad Request", e))?;
    validate_lan_auth_token(&code, "offer", token)?;
    Ok(code)
}

fn invite_code_from_answer_path(path: &str) -> Result<String, LanHttpError> {
    let (path, token) = extract_lan_auth_token(path)?;
    let Some(rest) = path.strip_prefix("/invite/") else {
        return Err(LanHttpError::new(404, "Not Found", "Unknown LAN SDP path"));
    };
    let Some(code) = rest.strip_suffix("/answer") else {
        return Err(LanHttpError::new(404, "Not Found", "Unknown LAN SDP path"));
    };
    if code.contains('/') || code.contains('?') || code.contains('#') {
        return Err(LanHttpError::new(
            400,
            "Bad Request",
            "Malformed invite path",
        ));
    }
    let code = normalize_invite_code(code).map_err(|e| LanHttpError::new(400, "Bad Request", e))?;
    validate_lan_auth_token(&code, "answer", token)?;
    Ok(code)
}

fn validate_sdp_payload(sdp: &str, label: &str) -> Result<(), String> {
    if sdp.len() > LAN_SDP_MAX_BODY_BYTES {
        return Err(format!("{label} exceeds the LAN SDP body limit"));
    }
    let trimmed = sdp.trim();
    if trimmed.is_empty() {
        return Err(format!("{label} is empty"));
    }
    if sdp.as_bytes().contains(&0) {
        return Err(format!("{label} contains a NUL byte"));
    }
    let lines: Vec<&str> = trimmed.lines().collect();
    if !lines
        .first()
        .map(|line| line.trim_end() == "v=0")
        .unwrap_or(false)
    {
        return Err(format!("{label} is not valid SDP: missing v=0 line"));
    }
    if !lines.iter().any(|line| line.starts_with("s="))
        || !lines.iter().any(|line| line.starts_with("t="))
    {
        return Err(format!(
            "{label} is not valid SDP: missing required session lines"
        ));
    }
    Ok(())
}

async fn write_lan_response(
    stream: &mut tokio::net::TcpStream,
    status: u16,
    reason: &str,
    content_type: Option<&str>,
    body: &[u8],
) -> Result<(), std::io::Error> {
    let mut response = format!(
        "HTTP/1.1 {} {}\r\nContent-Length: {}\r\nConnection: close\r\n",
        status,
        reason,
        body.len()
    );
    if let Some(content_type) = content_type {
        response.push_str(&format!("Content-Type: {content_type}\r\n"));
    }
    response.push_str("\r\n");
    stream.write_all(response.as_bytes()).await?;
    stream.write_all(body).await
}

// Tauri commands

/// Store an SDP offer so LAN peers can retrieve it by invite code.
/// Called by the host immediately after creating the WebRTC offer.
#[tauri::command]
pub async fn register_lan_sdp_offer(
    lan: State<'_, Arc<Mutex<LanSdpState>>>,
    invite_code: String,
    sdp_offer: String,
) -> Result<(), String> {
    let invite_code = normalize_invite_code(&invite_code)?;
    validate_sdp_payload(&sdp_offer, "SDP offer")?;
    lan.lock().await.offers.insert(invite_code, sdp_offer);
    Ok(())
}

/// Poll for an SDP answer posted by a LAN joiner.
#[tauri::command]
pub async fn poll_lan_sdp_answer(
    lan: State<'_, Arc<Mutex<LanSdpState>>>,
    invite_code: String,
) -> Result<Option<String>, String> {
    let invite_code = normalize_invite_code(&invite_code)?;
    Ok(lan.lock().await.answers.get(&invite_code).cloned())
}

/// Fetch the SDP offer from a peer's LAN server.
/// Returns the SDP string if the peer is serving this invite code, or None if unreachable / not found.
#[tauri::command]
pub async fn fetch_lan_sdp_offer(
    host: String,
    port: u16,
    invite_code: String,
) -> Result<Option<String>, String> {
    if port == 0 {
        return Ok(None);
    }
    let invite_code = normalize_invite_code(&invite_code)?;
    let addr = format!("{}:{}", host, port);
    let mut stream =
        match tokio::time::timeout(lan_sdp_io_timeout(), tokio::net::TcpStream::connect(&addr))
            .await
        {
            Ok(Ok(s)) => s,
            _ => return Ok(None),
        };

    let token = lan_auth_token(&invite_code, "offer");
    let req = format!(
        "GET /invite/{}?t={} HTTP/1.1\r\nHost: {}\r\nConnection: close\r\n\r\n",
        invite_code, token, host
    );
    if stream.write_all(req.as_bytes()).await.is_err() {
        return Ok(None);
    }

    let response = match read_lan_http_response(&mut stream).await {
        Ok(response) => response,
        Err(_) => return Ok(None),
    };
    if response.status == 404 || response.status != 200 {
        return Ok(None);
    }
    if !response
        .headers
        .get("content-type")
        .map(|v| v.to_ascii_lowercase().starts_with("application/json"))
        .unwrap_or(false)
    {
        return Ok(None);
    }

    if let Ok(json) = serde_json::from_slice::<serde_json::Value>(&response.body) {
        if let Some(sdp) = json.get("sdp").and_then(|v| v.as_str()) {
            if validate_sdp_payload(sdp, "SDP offer").is_ok() {
                return Ok(Some(sdp.to_string()));
            }
        }
    }
    Ok(None)
}

/// Post the SDP answer to the peer's LAN server.
#[tauri::command]
pub async fn post_lan_sdp_answer(
    host: String,
    port: u16,
    invite_code: String,
    sdp_answer: String,
) -> Result<(), String> {
    if port == 0 {
        return Err("LAN peer port is not available".to_string());
    }
    let invite_code = normalize_invite_code(&invite_code)?;
    validate_sdp_payload(&sdp_answer, "SDP answer")?;
    let addr = format!("{}:{}", host, port);
    let mut stream =
        tokio::time::timeout(lan_sdp_io_timeout(), tokio::net::TcpStream::connect(&addr))
            .await
            .map_err(|_| "LAN peer unreachable".to_string())?
            .map_err(|e| format!("Cannot connect to LAN peer: {}", e))?;

    let body = sdp_answer.as_bytes();
    let token = lan_auth_token(&invite_code, "answer");
    let req = format!(
        "POST /invite/{}/answer?t={} HTTP/1.1\r\nHost: {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        invite_code,
        token,
        host,
        body.len()
    );
    stream
        .write_all(req.as_bytes())
        .await
        .map_err(|e| e.to_string())?;
    stream.write_all(body).await.map_err(|e| e.to_string())?;

    let response = read_lan_http_response(&mut stream).await?;
    if response.status == 200 {
        Ok(())
    } else {
        Err(format!(
            "LAN peer rejected SDP answer: HTTP {}",
            response.status
        ))
    }
}

/// Remove offer/answer entries for a given invite code once the session is established or expires.
#[tauri::command]
pub async fn cleanup_lan_sdp(
    lan: State<'_, Arc<Mutex<LanSdpState>>>,
    invite_code: String,
) -> Result<(), String> {
    let invite_code = normalize_invite_code(&invite_code)?;
    let mut guard = lan.lock().await;
    guard.offers.remove(&invite_code);
    guard.answers.remove(&invite_code);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};
    use tokio::time::{sleep, timeout, Duration};

    const CODE: &str = "ABC123DEF456";
    const VALID_OFFER: &str = "v=0\r\ns=-\r\nt=0 0\r\na=group:BUNDLE 0\r\n";
    const VALID_ANSWER: &str = "v=0\r\ns=-\r\nt=0 0\r\na=setup:active\r\n";

    fn offer_path() -> String {
        format!("/invite/{CODE}?t={}", lan_auth_token(CODE, "offer"))
    }

    fn answer_path() -> String {
        format!("/invite/{CODE}/answer?t={}", lan_auth_token(CODE, "answer"))
    }

    async fn server_with_offer() -> (Arc<Mutex<LanSdpState>>, u16) {
        let state = Arc::new(Mutex::new(LanSdpState::new()));
        let port = start_lan_sdp_server(Arc::clone(&state))
            .await
            .expect("start lan server");
        state
            .lock()
            .await
            .offers
            .insert(CODE.to_string(), VALID_OFFER.to_string());
        (state, port)
    }

    async fn read_raw_response(stream: &mut TcpStream) -> String {
        let mut out = Vec::new();
        let mut buf = [0u8; 1024];
        loop {
            match timeout(Duration::from_millis(400), stream.read(&mut buf)).await {
                Ok(Ok(0)) | Err(_) => break,
                Ok(Ok(n)) => out.extend_from_slice(&buf[..n]),
                Ok(Err(_)) => break,
            }
        }
        String::from_utf8_lossy(&out).into_owned()
    }

    async fn mock_peer_once(response: &'static [u8]) -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind peer");
        let port = listener.local_addr().expect("peer addr").port();
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.expect("accept peer");
            let mut request = [0u8; 4096];
            let _ = socket.read(&mut request).await;
            let _ = socket.write_all(response).await;
        });
        port
    }

    #[tokio::test]
    async fn fragmented_valid_requests_work() {
        let (state, port) = server_with_offer().await;

        let mut get_stream = TcpStream::connect(("127.0.0.1", port))
            .await
            .expect("connect get");
        let get_request = format!(
            "GET {} HTTP/1.1\r\nHost: local\r\nConnection: close\r\n\r\n",
            offer_path()
        );
        let get_bytes = get_request.as_bytes();
        get_stream
            .write_all(&get_bytes[..24])
            .await
            .expect("write get chunk");
        sleep(Duration::from_millis(20)).await;
        get_stream
            .write_all(&get_bytes[24..])
            .await
            .expect("write get rest");
        let get_response = read_raw_response(&mut get_stream).await;
        assert!(get_response.starts_with("HTTP/1.1 200 OK"));
        assert!(get_response.contains("\\r\\ns=-\\r\\nt=0 0"));

        let body = VALID_ANSWER.as_bytes();
        let header = format!(
            "POST {} HTTP/1.1\r\nHost: local\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            answer_path(),
            body.len()
        );
        let mut post_stream = TcpStream::connect(("127.0.0.1", port))
            .await
            .expect("connect post");
        let header_bytes = header.as_bytes();
        post_stream
            .write_all(&header_bytes[..20])
            .await
            .expect("write post header chunk");
        sleep(Duration::from_millis(20)).await;
        post_stream
            .write_all(&header_bytes[20..])
            .await
            .expect("write post header rest");
        post_stream
            .write_all(&body[..8])
            .await
            .expect("write body chunk");
        sleep(Duration::from_millis(20)).await;
        post_stream
            .write_all(&body[8..])
            .await
            .expect("write body rest");
        let post_response = read_raw_response(&mut post_stream).await;
        assert!(post_response.starts_with("HTTP/1.1 200 OK"));
        assert_eq!(
            state.lock().await.answers.get(CODE).map(String::as_str),
            Some(VALID_ANSWER)
        );
    }

    #[tokio::test]
    async fn oversized_payload_fails_closed() {
        let (state, port) = server_with_offer().await;
        let mut stream = TcpStream::connect(("127.0.0.1", port))
            .await
            .expect("connect");
        let request = format!(
            "POST {} HTTP/1.1\r\nHost: local\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            answer_path(),
            LAN_SDP_MAX_BODY_BYTES + 1
        );
        stream.write_all(request.as_bytes()).await.expect("write");
        let response = read_raw_response(&mut stream).await;
        assert!(response.starts_with("HTTP/1.1 413 Payload Too Large"));
        assert!(state.lock().await.answers.get(CODE).is_none());
    }

    #[tokio::test]
    async fn malformed_requests_fail_closed() {
        let (_state, port) = server_with_offer().await;

        let mut bad_method = TcpStream::connect(("127.0.0.1", port))
            .await
            .expect("connect method");
        bad_method
            .write_all(b"PUT /invite/ABC123DEF456 HTTP/1.1\r\nHost: local\r\n\r\n")
            .await
            .expect("write method");
        let method_response = read_raw_response(&mut bad_method).await;
        assert!(method_response.starts_with("HTTP/1.1 405 Method Not Allowed"));

        let mut bad_code = TcpStream::connect(("127.0.0.1", port))
            .await
            .expect("connect code");
        bad_code
            .write_all(b"GET /invite/../../x?t=00000000000000000000000000000000 HTTP/1.1\r\nHost: local\r\n\r\n")
            .await
            .expect("write code");
        let code_response = read_raw_response(&mut bad_code).await;
        assert!(code_response.starts_with("HTTP/1.1 400 Bad Request"));
    }

    #[tokio::test]
    async fn malformed_answer_payload_fails_closed() {
        let (state, port) = server_with_offer().await;
        let body = b"not an sdp";
        let request = format!(
            "POST {} HTTP/1.1\r\nHost: local\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            answer_path(),
            body.len()
        );
        let mut stream = TcpStream::connect(("127.0.0.1", port))
            .await
            .expect("connect");
        stream.write_all(request.as_bytes()).await.expect("header");
        stream.write_all(body).await.expect("body");
        let response = read_raw_response(&mut stream).await;
        assert!(response.starts_with("HTTP/1.1 400 Bad Request"));
        assert!(state.lock().await.answers.get(CODE).is_none());
    }

    #[tokio::test]
    async fn repeated_connections_and_fetch_validation_work() {
        let (_state, port) = server_with_offer().await;
        for _ in 0..5 {
            let offer = fetch_lan_sdp_offer("127.0.0.1".to_string(), port, CODE.to_string())
                .await
                .expect("fetch");
            assert_eq!(offer.as_deref(), Some(VALID_OFFER));
        }
    }

    #[tokio::test]
    async fn incomplete_body_times_out() {
        let (_state, port) = server_with_offer().await;
        let mut stream = TcpStream::connect(("127.0.0.1", port))
            .await
            .expect("connect");
        stream
            .write_all(
                format!(
                    "POST {} HTTP/1.1\r\nHost: local\r\nContent-Length: 20\r\n\r\nv=0",
                    answer_path()
                )
                .as_bytes(),
            )
            .await
            .expect("write partial");
        let response = read_raw_response(&mut stream).await;
        assert!(response.starts_with("HTTP/1.1 408 Request Timeout"));
    }

    #[tokio::test]
    async fn peer_rejection_is_not_reported_as_success() {
        let port = mock_peer_once(
            b"HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        )
        .await;
        let err = post_lan_sdp_answer(
            "127.0.0.1".to_string(),
            port,
            CODE.to_string(),
            VALID_ANSWER.to_string(),
        )
        .await
        .expect_err("peer rejection should fail");
        assert!(err.contains("HTTP 500"));
    }

    #[tokio::test]
    async fn malformed_peer_offer_response_is_ignored() {
        let body = b"{\"sdp\":\"not an sdp\"}";
        let response = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(),
            String::from_utf8_lossy(body)
        );
        let leaked: &'static [u8] = Box::leak(response.into_bytes().into_boxed_slice());
        let port = mock_peer_once(leaked).await;
        let offer = fetch_lan_sdp_offer("127.0.0.1".to_string(), port, CODE.to_string())
            .await
            .expect("fetch");
        assert!(offer.is_none());
    }
}
