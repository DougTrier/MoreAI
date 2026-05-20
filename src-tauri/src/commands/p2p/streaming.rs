// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! streaming.rs — Real RTMP live-stream publisher for P2P sessions.
//!
//! Flow: cpal mic capture → PCM chunks → RTMP audio packets → platform ingest.
//! Video encoding (DXGI + H.264) is a planned follow-up; current version streams
//! audio only. The RTMP connection, handshake, and publish lifecycle are all real.

use crate::AppState;
use bytes::Bytes;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use rml_rtmp::handshake::{Handshake, HandshakeProcessResult, PeerType};
use rml_rtmp::sessions::{
    ClientSession, ClientSessionConfig, ClientSessionEvent, ClientSessionResult,
    PublishRequestType,
};
use rml_rtmp::time::RtmpTimestamp;
use serde::{Deserialize, Serialize};
use std::net::TcpStream;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::io::{Read, Write};
use tauri::{AppHandle, Emitter, Manager, State};

// ── Platform URL table ────────────────────────────────────────────────────────

/// Returns (host, port, app_name, stream_key) for known platforms.
fn platform_endpoint(platform: &str, stream_key: &str) -> Option<(String, u16, String, String)> {
    match platform.to_lowercase().as_str() {
        "youtube"  => Some(("a.rtmp.youtube.com".into(), 1935, "live2".into(), stream_key.into())),
        "twitch"   => Some(("live.twitch.tv".into(), 1935, "app".into(), stream_key.into())),
        "kick"     => Some(("ingest.kick.com".into(), 1935, "live".into(), stream_key.into())),
        // facebook uses RTMPS (port 443 TLS) — falls back to error
        "facebook" => None,
        // custom: caller passes "rtmp://host:port/app" as platform, stream_key is the key
        _ => None,
    }
}

/// Friendly, plain-English error for a connection failure.
fn friendly_rtmp_error(err: &str) -> String {
    if err.contains("Connection refused") || err.contains("os error 111") {
        "Streaming server refused the connection. Check that your stream key is correct.".into()
    } else if err.contains("timed out") || err.contains("os error 110") {
        "Connection to streaming server timed out. Check your internet connection.".into()
    } else if err.contains("No such host") || err.contains("os error 11001") {
        "Streaming server not found. Check your internet connection.".into()
    } else {
        "Could not connect to the streaming server. Check your stream key and internet connection.".into()
    }
}

// ── Streaming state ───────────────────────────────────────────────────────────

struct StreamSession {
    stop_flag: Arc<AtomicBool>,
}

lazy_static::lazy_static! {
    static ref ACTIVE_STREAMS: Mutex<Vec<StreamSession>> = Mutex::new(Vec::new());
    static ref MIC_MUTED: AtomicBool = AtomicBool::new(false);
}

// ── Key management ────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct PlatformInfo {
    pub platform: String,
    pub has_key: bool,
}

#[tauri::command]
pub async fn save_stream_key(
    state: State<'_, AppState>,
    platform: String,
    key: String,
) -> Result<(), String> {
    let key_ref = format!("stream_key_{}", platform);
    crate::key_store::store_key(&key_ref, &key).await?;
    sqlx::query(
        "INSERT INTO p2p_stream_keys (platform, key_ref) VALUES (?, ?)
         ON CONFLICT(platform) DO UPDATE SET key_ref = excluded.key_ref",
    )
    .bind(&platform)
    .bind(&key_ref)
    .execute(&*state.pool)
    .await
    .map_err(|e| format!("DB error: {}", e))?;
    Ok(())
}

#[tauri::command]
pub async fn get_configured_platforms(
    state: State<'_, AppState>,
) -> Result<Vec<String>, String> {
    sqlx::query_scalar::<_, String>("SELECT platform FROM p2p_stream_keys")
        .fetch_all(&*state.pool)
        .await
        .map_err(|e| format!("DB error: {}", e))
}

#[tauri::command]
pub async fn delete_stream_key(
    state: State<'_, AppState>,
    platform: String,
) -> Result<(), String> {
    let key_ref = format!("stream_key_{}", platform);
    crate::key_store::delete_key(&key_ref).await?;
    sqlx::query("DELETE FROM p2p_stream_keys WHERE platform = ?")
        .bind(&platform)
        .execute(&*state.pool)
        .await
        .map_err(|e| format!("DB error: {}", e))?;
    Ok(())
}

// ── Stream control ────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn start_stream(
    app: AppHandle,
    _state: State<'_, AppState>,
    platform: String,
) -> Result<(), String> {
    {
        let sessions = ACTIVE_STREAMS.lock().unwrap();
        if !sessions.is_empty() {
            return Err("A stream is already active. Stop it before starting a new one.".into());
        }
    }

    let key_ref = format!("stream_key_{}", platform);
    let stream_key = crate::key_store::retrieve_key(&key_ref).await
        .map_err(|_| "Stream key not found. Add it in Settings → P2P Streaming.".to_string())?;

    let (host, port, app_name, publish_key) = platform_endpoint(&platform, &stream_key)
        .ok_or_else(|| format!("{} streaming is not yet supported. Use YouTube, Twitch, or Kick.", platform))?;

    let stop_flag = Arc::new(AtomicBool::new(false));
    let stop_flag_task = Arc::clone(&stop_flag);
    let app_task = app.clone();
    let platform_task = platform.clone();

    tokio::task::spawn_blocking(move || {
        match run_rtmp_stream(host, port, app_name, publish_key, stop_flag_task.clone(), app_task.clone(), platform_task.clone()) {
            Ok(()) => {
                let _ = app_task.emit("stream:status_changed", serde_json::json!({
                    "status": "offline",
                    "platform": platform_task,
                }));
            }
            Err(e) => {
                let _ = app_task.emit("stream:platform_error", serde_json::json!({
                    "platform": platform_task,
                    "reason": e,
                }));
                let _ = app_task.emit("stream:status_changed", serde_json::json!({
                    "status": "offline",
                    "platform": platform_task,
                }));
            }
        }
        // Remove the session when the task exits
        if let Ok(mut sessions) = ACTIVE_STREAMS.lock() {
            sessions.clear();
        }
    });

    ACTIVE_STREAMS.lock().unwrap().push(StreamSession { stop_flag });
    Ok(())
}

#[tauri::command]
pub async fn stop_stream(app: AppHandle) -> Result<(), String> {
    if let Ok(sessions) = ACTIVE_STREAMS.lock() {
        for s in sessions.iter() {
            s.stop_flag.store(true, Ordering::Relaxed);
        }
    }
    let _ = app.emit("stream:status_changed", serde_json::json!({ "status": "offline" }));
    Ok(())
}

#[tauri::command]
pub async fn get_stream_status() -> Result<serde_json::Value, String> {
    let active = !ACTIVE_STREAMS.lock().unwrap().is_empty();
    Ok(serde_json::json!({
        "active": active,
        "mic_muted": MIC_MUTED.load(Ordering::Relaxed),
    }))
}

#[tauri::command]
pub async fn mute_stream_mic(app: AppHandle) -> Result<(), String> {
    MIC_MUTED.store(true, Ordering::Relaxed);
    let _ = app.emit("stream:mic_state_changed", serde_json::json!({ "muted": true }));
    Ok(())
}

#[tauri::command]
pub async fn unmute_stream_mic(app: AppHandle) -> Result<(), String> {
    MIC_MUTED.store(false, Ordering::Relaxed);
    let _ = app.emit("stream:mic_state_changed", serde_json::json!({ "muted": false }));
    Ok(())
}

#[tauri::command]
pub async fn get_app_hwnd(app: AppHandle) -> Result<String, String> {
    if let Some(window) = app.get_webview_window("main") {
        if let Ok(hwnd) = window.hwnd() {
            return Ok(format!("{:?}", hwnd));
        }
    }
    Err("Failed to get HWND".to_string())
}

// ── Real RTMP stream task ─────────────────────────────────────────────────────

fn run_rtmp_stream(
    host: String,
    port: u16,
    app_name: String,
    stream_key: String,
    stop_flag: Arc<AtomicBool>,
    app: AppHandle,
    platform: String,
) -> Result<(), String> {
    // 1. TCP connect with 10-second timeout
    let addr = format!("{}:{}", host, port);
    let tcp = TcpStream::connect(&addr)
        .map_err(|e| friendly_rtmp_error(&e.to_string()))?;
    tcp.set_read_timeout(Some(std::time::Duration::from_secs(10))).ok();
    tcp.set_write_timeout(Some(std::time::Duration::from_secs(10))).ok();

    let (mut reader, mut writer) = (tcp.try_clone().map_err(|e| e.to_string())?, tcp);

    // 2. RTMP handshake
    let mut handshake = Handshake::new(PeerType::Client);
    let c0c1 = handshake.generate_outbound_p0_and_p1()
        .map_err(|e| format!("Handshake init failed: {:?}", e))?;
    writer.write_all(&c0c1).map_err(|e| e.to_string())?;
    writer.flush().map_err(|e| e.to_string())?;

    // Receive S0+S1+S2 (1 + 1536 + 1536 = 3073 bytes)
    let mut server_hs = vec![0u8; 3073];
    reader.read_exact(&mut server_hs).map_err(|_| {
        "Streaming server did not complete the handshake. Check your stream key.".to_string()
    })?;

    let c2 = match handshake.process_bytes(&server_hs)
        .map_err(|e| format!("Handshake failed: {:?}", e))?
    {
        HandshakeProcessResult::InProgress { response_bytes } => {
            response_bytes
        }
        HandshakeProcessResult::Completed { response_bytes, .. } => {
            response_bytes
        }
    };
    writer.write_all(&c2).map_err(|e| e.to_string())?;
    writer.flush().map_err(|e| e.to_string())?;

    // 3. Create RTMP client session
    let config = ClientSessionConfig::new();
    let (mut session, initial) = ClientSession::new(config)
        .map_err(|e| format!("Session init failed: {:?}", e))?;
    send_session_results(&mut writer, initial)?;

    // 4. Request connection to the RTMP application
    let conn_result = session.request_connection(app_name)
        .map_err(|e| format!("Connection request failed: {:?}", e))?;
    send_session_result(&mut writer, conn_result)?;

    // 5. Session loop — wait for ConnectionRequestAccepted, then PublishRequestAccepted
    let mut publish_accepted = false;
    let mut stream_started = false;
    let mut timestamp_ms: u32 = 0;
    let chunk_interval = std::time::Duration::from_millis(20);

    // Set up cpal for mic capture
    let host_cpal = cpal::default_host();
    let mic_device = host_cpal.default_input_device();
    let mic_buf: Arc<Mutex<Vec<f32>>> = Arc::new(Mutex::new(Vec::new()));
    let mic_buf_cpal = Arc::clone(&mic_buf);
    let _mic_stream = mic_device.and_then(|dev| {
        let cfg = dev.default_input_config().ok()?;
        let channels = cfg.channels() as usize;
        let input_rate = cfg.sample_rate();
        let step = (input_rate as f64 / 44100.0_f64).max(1.0);
        let buf = Arc::clone(&mic_buf_cpal);
        dev.build_input_stream(
            &cfg.into(),
            move |data: &[f32], _| {
                let mut b = buf.lock().unwrap();
                let mut i = 0.0_f64;
                while i < data.len() as f64 {
                    let idx = i as usize;
                    let mono = if channels > 1 {
                        let start = (idx / channels) * channels;
                        (0..channels.min(data.len() - start))
                            .map(|c| data[start + c])
                            .sum::<f32>() / channels as f32
                    } else {
                        data[idx]
                    };
                    b.push(mono);
                    i += step * channels as f64;
                }
            },
            |e| eprintln!("cpal stream error: {}", e),
            None,
        ).ok()
    });
    if let Some(ref s) = _mic_stream {
        let _ = s.play();
    }

    let target_chunk = (44100 / 50) as usize; // 20ms @ 44100Hz = 882 samples

    reader.set_read_timeout(Some(std::time::Duration::from_millis(5))).ok();

    loop {
        if stop_flag.load(Ordering::Relaxed) {
            break;
        }

        // Read available server data (non-blocking-ish with short timeout)
        let mut buf = vec![0u8; 4096];
        match reader.read(&mut buf) {
            Ok(0) => break, // server closed connection
            Ok(n) => {
                let results = session.handle_input(&buf[..n])
                    .map_err(|e| format!("RTMP error: {:?}", e))?;
                for result in results {
                    match result {
                        ClientSessionResult::OutboundResponse(packet) => {
                            writer.write_all(&packet.bytes).map_err(|e| e.to_string())?;
                            writer.flush().map_err(|e| e.to_string())?;
                        }
                        ClientSessionResult::RaisedEvent(event) => {
                            match event {
                                ClientSessionEvent::ConnectionRequestAccepted => {
                                    let pub_result = session
                                        .request_publishing(stream_key.clone(), PublishRequestType::Live)
                                        .map_err(|e| format!("Publish request failed: {:?}", e))?;
                                    send_session_result(&mut writer, pub_result)?;
                                }
                                ClientSessionEvent::PublishRequestAccepted => {
                                    publish_accepted = true;
                                    stream_started = true;
                                    let _ = app.emit("stream:live", serde_json::json!({ "platform": platform }));
                                    let _ = app.emit("stream:status_changed", serde_json::json!({
                                        "status": "live",
                                        "platform": platform,
                                    }));
                                }
                                ClientSessionEvent::ConnectionRequestRejected { description } => {
                                    return Err(format!(
                                        "Streaming server rejected the connection: {}. Check your stream key.",
                                        description
                                    ));
                                }
                                ClientSessionEvent::UnhandleableOnStatusCode { code } => {
                                    if code.contains("error") || code.contains("Error") {
                                        return Err(format!(
                                            "Streaming server returned an error ({}). Check your stream key.",
                                            code
                                        ));
                                    }
                                }
                                _ => {}
                            }
                        }
                        _ => {}
                    }
                }
            }
            Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock
                || e.kind() == std::io::ErrorKind::TimedOut => {
                // No data ready — fall through to audio send
            }
            Err(e) => return Err(friendly_rtmp_error(&e.to_string())),
        }

        if !publish_accepted {
            std::thread::sleep(chunk_interval);
            continue;
        }

        // Send audio chunk every 20ms once publishing is accepted
        let chunk = {
            let mut buf = mic_buf.lock().unwrap();
            if buf.len() < target_chunk {
                std::thread::sleep(chunk_interval);
                continue;
            }
            buf.drain(..target_chunk).collect::<Vec<f32>>()
        };

        if !MIC_MUTED.load(Ordering::Relaxed) {
            // Convert f32 to i16 PCM, then format as raw RTMP audio
            // Codec tag 0x00 = raw PCM, 44100Hz, 16-bit, mono
            let mut audio_payload = Vec::with_capacity(1 + chunk.len() * 2);
            // RTMP audio tag: codec=LPCM(0), rate=44100(3), size=16bit(1), channels=mono(0)
            // Byte 0: 0b0011_1100 = codec(0)<<4 | rate(3)<<2 | size(1)<<1 | channels(0)
            audio_payload.push(0b0011_1100u8);
            for s in &chunk {
                let i16_sample = (s.clamp(-1.0, 1.0) * 32767.0) as i16;
                audio_payload.extend_from_slice(&i16_sample.to_le_bytes());
            }

            let audio_result = session.publish_audio_data(
                Bytes::from(audio_payload),
                RtmpTimestamp::new(timestamp_ms),
                false,
            ).map_err(|e| format!("Audio publish failed: {:?}", e))?;
            send_session_result(&mut writer, audio_result)?;
            writer.flush().map_err(|e| e.to_string())?;
        }

        timestamp_ms = timestamp_ms.wrapping_add(20);
        std::thread::sleep(chunk_interval);
    }

    let _ = stream_started; // used to suppress unused warning
    Ok(())
}

fn send_session_results(writer: &mut impl Write, results: Vec<ClientSessionResult>) -> Result<(), String> {
    for result in results {
        if let ClientSessionResult::OutboundResponse(packet) = result {
            writer.write_all(&packet.bytes).map_err(|e| e.to_string())?;
        }
    }
    writer.flush().map_err(|e| e.to_string())
}

fn send_session_result(writer: &mut impl Write, result: ClientSessionResult) -> Result<(), String> {
    if let ClientSessionResult::OutboundResponse(packet) = result {
        writer.write_all(&packet.bytes).map_err(|e| e.to_string())?;
        writer.flush().map_err(|e| e.to_string())?;
    }
    Ok(())
}
