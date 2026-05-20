// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! audio.rs — Push-to-Talk Audio Backend for P2P

use cpal::traits::{DeviceTrait, HostTrait};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};
use tokio::sync::Mutex;

#[derive(Serialize, Deserialize, Clone)]
pub struct AudioDevice {
    pub id: String,
    pub name: String,
}

/// Persistent audio session state managed by Tauri.
pub struct AudioState {
    /// Index into the cpal device list.
    pub device_idx: usize,
    /// "push_to_talk" or "always_on"
    pub mode: String,
    /// Whether the mic is currently transmitting.
    pub ptt_active: bool,
    /// Stop signal for the active capture task. Drop to stop.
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
    audio: State<'_, Arc<Mutex<AudioState>>>,
    device_id: String,
) -> Result<(), String> {
    let idx: usize = device_id.parse().map_err(|_| "Invalid device id".to_string())?;
    let mut a = audio.lock().await;
    a.device_idx = idx;
    Ok(())
}

#[tauri::command]
pub async fn enable_ptt_audio(
    app: AppHandle,
    audio: State<'_, Arc<Mutex<AudioState>>>,
) -> Result<(), String> {
    let mut a = audio.lock().await;
    if a.ptt_active {
        return Ok(()); // Already active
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

    let (stop_tx, stop_rx) = tokio::sync::oneshot::channel::<()>();

    // Spawn a task that holds the cpal stream alive until stopped.
    // TODO: Route captured PCM samples to the WebRTC audio track via Opus encoding.
    //       Requires: opus crate + TrackLocalStaticSample::write_sample.
    tokio::task::spawn_blocking(move || {
        use cpal::traits::StreamTrait;
        let stream = device
            .build_input_stream(
                &config.into(),
                move |_data: &[f32], _: &cpal::InputCallbackInfo| {
                    // Placeholder: audio captured but not yet routed to WebRTC
                },
                move |err| eprintln!("cpal stream error: {}", err),
                None,
            )
            .ok();

        if let Some(s) = stream {
            let _ = s.play();
            // Block until stop signal received
            let rt = tokio::runtime::Handle::current();
            rt.block_on(async { stop_rx.await.ok() });
        }
    });

    a.ptt_active = true;
    a.stop_tx = Some(stop_tx);

    let _ = app.emit("p2p:audio_state_changed", serde_json::json!({"active": true, "mode": a.mode}));
    Ok(())
}

#[tauri::command]
pub async fn disable_ptt_audio(
    app: AppHandle,
    audio: State<'_, Arc<Mutex<AudioState>>>,
) -> Result<(), String> {
    let mut a = audio.lock().await;
    if let Some(tx) = a.stop_tx.take() {
        let _ = tx.send(());
    }
    a.ptt_active = false;
    let _ = app.emit("p2p:audio_state_changed", serde_json::json!({"active": false, "mode": a.mode}));
    Ok(())
}

#[tauri::command]
pub async fn set_audio_mode(
    app: AppHandle,
    audio: State<'_, Arc<Mutex<AudioState>>>,
    mode: String,
) -> Result<(), String> {
    if mode != "push_to_talk" && mode != "always_on" {
        return Err("mode must be 'push_to_talk' or 'always_on'".to_string());
    }
    let mut a = audio.lock().await;
    a.mode = mode.clone();

    // If switching to always_on and not already active, start capture
    if mode == "always_on" && !a.ptt_active {
        drop(a); // release lock before calling enable
        // Note: enable_ptt_audio will be called by the frontend after this returns.
        // Emitting an event so React can trigger it.
        let _ = app.emit("p2p:audio_mode_changed", serde_json::json!({"mode": "always_on"}));
    } else {
        let _ = app.emit("p2p:audio_mode_changed", serde_json::json!({"mode": mode}));
    }
    Ok(())
}
