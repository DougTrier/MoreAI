// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! audio.rs — Push-to-Talk audio capture and playback for P2P sessions.
//!
//! Audio path: cpal capture → downsample to 16 kHz mono → i16 PCM →
//!             base64 encode → send over WebRTC DataChannel.
//! Receive:    DataChannel "audio_chunk" → Tauri event → React Web Audio API.

use base64::engine::{general_purpose::STANDARD as B64, Engine};
use bytes::Bytes;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, State};
use tokio::sync::Mutex as AsyncMutex;

use crate::commands::p2p::transport::{TransportState, P2PEnvelope, send_control_message};

#[derive(Serialize, Deserialize, Clone)]
pub struct AudioDevice {
    pub id: String,
    pub name: String,
}

pub struct AudioState {
    pub device_idx: usize,
    pub mode: String,
    pub ptt_active: bool,
    /// Drop this sender to stop the capture task.
    pub stop_tx: Option<tokio::sync::oneshot::Sender<()>>,
}

impl AudioState {
    pub fn new() -> Self {
        Self {
            device_idx: 0,
            mode: "push_to_talk".to_string(),
            ptt_active: false,
            stop_tx: None,
        }
    }
}

// ── Commands ──────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn p2p_get_audio_devices() -> Result<Vec<AudioDevice>, String> {
    let host = cpal::default_host();
    let devices = host.input_devices().map_err(|e| e.to_string())?;
    let mut list = Vec::new();
    for (idx, device) in devices.enumerate() {
        if let Ok(desc) = device.description() {
            list.push(AudioDevice { id: idx.to_string(), name: desc.to_string() });
        }
    }
    Ok(list)
}

#[tauri::command]
pub async fn set_audio_device(
    audio: State<'_, Arc<AsyncMutex<AudioState>>>,
    device_id: String,
) -> Result<(), String> {
    let idx: usize = device_id.parse().map_err(|_| "Invalid device id".to_string())?;
    let mut a = audio.lock().await;
    a.device_idx = idx;
    Ok(())
}

/// Start capturing from the selected input device.
/// Captured PCM is sent to the connected peer over the WebRTC DataChannel.
#[tauri::command]
pub async fn enable_ptt_audio(
    app: AppHandle,
    audio: State<'_, Arc<AsyncMutex<AudioState>>>,
    ts: State<'_, Arc<AsyncMutex<TransportState>>>,
) -> Result<(), String> {
    let mut a = audio.lock().await;
    if a.ptt_active {
        return Ok(());
    }

    let host = cpal::default_host();
    let device = host
        .input_devices()
        .map_err(|e| e.to_string())?
        .nth(a.device_idx)
        .or_else(|| host.default_input_device())
        .ok_or_else(|| "No audio input device found".to_string())?;

    let config = device
        .default_input_config()
        .map_err(|e| format!("Audio config error: {}", e))?;

    let input_sample_rate: u32 = config.sample_rate();
    let input_channels = config.channels() as usize;
    let target_sample_rate: u32 = 16_000;

    // Accumulate cpal samples in a shared buffer
    let sample_buf: Arc<Mutex<Vec<f32>>> = Arc::new(Mutex::new(Vec::new()));
    let sample_buf_cpal = Arc::clone(&sample_buf);

    let (stop_tx, stop_rx) = tokio::sync::oneshot::channel::<()>();

    // cpal stream runs in a blocking thread
    let ts_arc = Arc::clone(&*ts);
    tokio::task::spawn_blocking(move || {
        let stream = match config.sample_format() {
            cpal::SampleFormat::F32 => {
                let buf = Arc::clone(&sample_buf_cpal);
                device.build_input_stream(
                    &config.into(),
                    move |data: &[f32], _| {
                        // Downsample: mix to mono, then decimate to target rate
                        let step = (input_sample_rate as f64 / target_sample_rate as f64).max(1.0);
                        let mut buf = buf.lock().unwrap();
                        let mut i = 0.0_f64;
                        while i < data.len() as f64 {
                            let idx = i as usize;
                            // Mix channels to mono
                            let mono: f32 = if input_channels > 1 {
                                let frame_start = (idx / input_channels) * input_channels;
                                (0..input_channels.min(data.len() - frame_start))
                                    .map(|c| data[frame_start + c])
                                    .sum::<f32>() / input_channels as f32
                            } else {
                                data[idx]
                            };
                            buf.push(mono);
                            i += step * input_channels as f64;
                        }
                    },
                    move |err| eprintln!("cpal input error: {}", err),
                    None,
                )
            }
            cpal::SampleFormat::I16 => {
                let buf = Arc::clone(&sample_buf_cpal);
                device.build_input_stream(
                    &config.into(),
                    move |data: &[i16], _| {
                        let step = (input_sample_rate as f64 / target_sample_rate as f64).max(1.0);
                        let mut buf = buf.lock().unwrap();
                        let mut i = 0.0_f64;
                        while i < data.len() as f64 {
                            let idx = i as usize;
                            let frame_start = (idx / input_channels) * input_channels;
                            let mono: f32 = (0..input_channels.min(data.len() - frame_start))
                                .map(|c| data[frame_start + c] as f32 / 32768.0)
                                .sum::<f32>() / input_channels as f32;
                            buf.push(mono);
                            i += step * input_channels as f64;
                        }
                    },
                    move |err| eprintln!("cpal input error: {}", err),
                    None,
                )
            }
            _ => return, // unsupported format — silently skip
        };

        let stream = match stream {
            Ok(s) => s,
            Err(e) => { eprintln!("Failed to build cpal stream: {}", e); return; }
        };
        let _ = stream.play();

        // Drain buffer and send every 20ms in a separate async task
        let chunk_size = (target_sample_rate / 50) as usize; // 20ms = 320 samples at 16kHz
        let rt = tokio::runtime::Handle::current();
        rt.block_on(async move {
            let mut interval = tokio::time::interval(std::time::Duration::from_millis(20));
            let mut _stop = stop_rx;
            loop {
                tokio::select! {
                    _ = interval.tick() => {
                        let chunk: Vec<f32> = {
                            let mut buf = sample_buf.lock().unwrap();
                            if buf.len() < chunk_size { continue; }
                            buf.drain(..chunk_size).collect()
                        };

                        // f32 → i16 LE bytes
                        let pcm_bytes: Vec<u8> = chunk.iter()
                            .map(|&s| (s.clamp(-1.0, 1.0) * 32767.0) as i16)
                            .flat_map(|s| s.to_le_bytes())
                            .collect();

                        let b64 = B64.encode(&pcm_bytes);
                        let dc_opt = {
                            let ts = ts_arc.lock().await;
                            ts.control_dc.clone()
                        };
                        if let Some(dc) = dc_opt {
                            let envelope = serde_json::json!({
                                "msg_type": "audio_chunk",
                                "payload": b64
                            }).to_string();
                            let _ = dc.send(&Bytes::from(envelope)).await;
                        }
                    }
                    _ = &mut _stop => break,
                }
            }
        });
    });

    a.ptt_active = true;
    a.stop_tx = Some(stop_tx);
    let _ = app.emit("p2p:audio_state_changed", serde_json::json!({"active": true, "mode": a.mode}));
    // Notify connected peer of our mute state
    let ts_notify = Arc::clone(&*ts);
    tauri::async_runtime::spawn(async move {
        let _ = send_control_message(&ts_notify, &P2PEnvelope {
            msg_type: "audio_state".to_string(),
            payload: serde_json::json!({"active": true}).to_string(),
        }).await;
    });
    Ok(())
}

#[tauri::command]
pub async fn disable_ptt_audio(
    app: AppHandle,
    audio: State<'_, Arc<AsyncMutex<AudioState>>>,
    ts: State<'_, Arc<AsyncMutex<TransportState>>>,
) -> Result<(), String> {
    let mut a = audio.lock().await;
    if let Some(tx) = a.stop_tx.take() {
        let _ = tx.send(());
    }
    a.ptt_active = false;
    let _ = app.emit("p2p:audio_state_changed", serde_json::json!({"active": false, "mode": a.mode}));
    // Notify connected peer of our mute state
    let ts_notify = Arc::clone(&*ts);
    tauri::async_runtime::spawn(async move {
        let _ = send_control_message(&ts_notify, &P2PEnvelope {
            msg_type: "audio_state".to_string(),
            payload: serde_json::json!({"active": false}).to_string(),
        }).await;
    });
    Ok(())
}

#[tauri::command]
pub async fn set_audio_mode(
    app: AppHandle,
    audio: State<'_, Arc<AsyncMutex<AudioState>>>,
    mode: String,
) -> Result<(), String> {
    if mode != "push_to_talk" && mode != "always_on" {
        return Err("mode must be 'push_to_talk' or 'always_on'".to_string());
    }
    let mut a = audio.lock().await;
    a.mode = mode.clone();
    let _ = app.emit("p2p:audio_mode_changed", serde_json::json!({"mode": mode}));
    Ok(())
}
