// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! lan_server.rs — Minimal HTTP server for LAN SDP fast path.
//!
//! When both peers are on the same LAN, SDP offer/answer can be exchanged
//! directly via TCP (< 1ms) instead of routing through Nostr relays (200-500ms).
//! This server runs on a random port and its address is advertised in mDNS TXT.

use std::collections::HashMap;
use std::sync::Arc;
use tauri::State;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::Mutex;

pub struct LanSdpState {
    pub port: u16,
    pub offers: HashMap<String, String>, // invite_code → sdp_offer
    pub answers: HashMap<String, String>, // invite_code → sdp_answer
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

/// Start the LAN SDP HTTP server on a random port.
/// Stores the bound port in state. Called once at app startup from lib.rs.
pub async fn start_lan_sdp_server(state: Arc<Mutex<LanSdpState>>) -> Result<u16, String> {
    let listener = TcpListener::bind("0.0.0.0:0")
        .await
        .map_err(|e| format!("Cannot start LAN SDP server: {}", e))?;

    let port = listener.local_addr().map_err(|e| e.to_string())?.port();

    state.lock().await.port = port;

    let state_task = Arc::clone(&state);
    tokio::spawn(async move {
        loop {
            match listener.accept().await {
                Ok((stream, _addr)) => {
                    let s = Arc::clone(&state_task);
                    tokio::spawn(async move {
                        handle_lan_connection(stream, s).await;
                    });
                }
                Err(_) => break,
            }
        }
    });

    Ok(port)
}

async fn handle_lan_connection(mut stream: tokio::net::TcpStream, state: Arc<Mutex<LanSdpState>>) {
    let mut buf = vec![0u8; 16384];
    let n = match stream.read(&mut buf).await {
        Ok(n) if n > 0 => n,
        _ => return,
    };

    let request = String::from_utf8_lossy(&buf[..n]);
    let first_line = request.lines().next().unwrap_or("");
    let mut parts = first_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let path = parts.next().unwrap_or("");

    match method {
        "GET" if path.starts_with("/invite/") => {
            let code = path.trim_start_matches("/invite/");
            let guard = state.lock().await;
            let response = if let Some(sdp) = guard.offers.get(code) {
                let escaped = serde_json::to_string(sdp).unwrap_or_default();
                let body = format!("{{\"sdp\":{}}}", escaped);
                format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
                    body.len(),
                    body
                )
            } else {
                "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n".to_string()
            };
            let _ = stream.write_all(response.as_bytes()).await;
        }
        "POST" if path.starts_with("/invite/") && path.ends_with("/answer") => {
            let code = path
                .trim_start_matches("/invite/")
                .trim_end_matches("/answer");
            let headers_end = buf[..n]
                .windows(4)
                .position(|w| w == b"\r\n\r\n")
                .map(|i| i + 4)
                .unwrap_or(n);
            let answer = String::from_utf8_lossy(&buf[headers_end..n]).into_owned();
            state.lock().await.answers.insert(code.to_string(), answer);
            let _ = stream
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n")
                .await;
        }
        _ => {
            let _ = stream
                .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n")
                .await;
        }
    }
}

// ── Tauri commands ─────────────────────────────────────────────────────────────

/// Store an SDP offer so LAN peers can retrieve it by invite code.
/// Called by the host immediately after creating the WebRTC offer.
#[tauri::command]
pub async fn register_lan_sdp_offer(
    lan: State<'_, Arc<Mutex<LanSdpState>>>,
    invite_code: String,
    sdp_offer: String,
) -> Result<(), String> {
    lan.lock().await.offers.insert(invite_code, sdp_offer);
    Ok(())
}

/// Poll for an SDP answer posted by a LAN joiner.
#[tauri::command]
pub async fn poll_lan_sdp_answer(
    lan: State<'_, Arc<Mutex<LanSdpState>>>,
    invite_code: String,
) -> Result<Option<String>, String> {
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
    let addr = format!("{}:{}", host, port);
    let mut stream = match tokio::time::timeout(
        std::time::Duration::from_secs(2),
        tokio::net::TcpStream::connect(&addr),
    )
    .await
    {
        Ok(Ok(s)) => s,
        _ => return Ok(None),
    };

    let req = format!(
        "GET /invite/{} HTTP/1.1\r\nHost: {}\r\nConnection: close\r\n\r\n",
        invite_code, host
    );
    if stream.write_all(req.as_bytes()).await.is_err() {
        return Ok(None);
    }

    let mut buf = vec![0u8; 8192];
    let n = match stream.read(&mut buf).await {
        Ok(n) => n,
        Err(_) => return Ok(None),
    };

    let response = String::from_utf8_lossy(&buf[..n]);
    if !response.starts_with("HTTP/1.1 200") {
        return Ok(None);
    }

    if let Some(body_start) = response.find("\r\n\r\n") {
        let body = &response[body_start + 4..];
        if let Ok(json) = serde_json::from_str::<serde_json::Value>(body) {
            return Ok(json
                .get("sdp")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string()));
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
    let addr = format!("{}:{}", host, port);
    let mut stream = tokio::time::timeout(
        std::time::Duration::from_secs(2),
        tokio::net::TcpStream::connect(&addr),
    )
    .await
    .map_err(|_| "LAN peer unreachable".to_string())?
    .map_err(|e| format!("Cannot connect to LAN peer: {}", e))?;

    let body = sdp_answer.as_bytes();
    let req = format!(
        "POST /invite/{}/answer HTTP/1.1\r\nHost: {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        invite_code,
        host,
        body.len()
    );
    stream
        .write_all(req.as_bytes())
        .await
        .map_err(|e| e.to_string())?;
    stream.write_all(body).await.map_err(|e| e.to_string())?;

    let mut resp = vec![0u8; 64];
    let _ = stream.read(&mut resp).await;
    Ok(())
}

/// Remove offer/answer entries for a given invite code once the session is established or expires.
#[tauri::command]
pub async fn cleanup_lan_sdp(
    lan: State<'_, Arc<Mutex<LanSdpState>>>,
    invite_code: String,
) -> Result<(), String> {
    let mut guard = lan.lock().await;
    guard.offers.remove(&invite_code);
    guard.answers.remove(&invite_code);
    Ok(())
}
