// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! pooling.rs — Swarm Resource Pooling & Model Discovery

use super::transport::{send_control_message, P2PEnvelope, TransportState};
use crate::AppState;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};
use tokio::sync::Mutex;

#[derive(Serialize, Deserialize, Clone)]
pub struct PeerModelAdvertisement {
    pub model_id: String,
    pub display_name: String,
    pub model_name: String,
    pub provider_type: String,
    pub vram_required_mb: u32,
    pub vram_available_mb: u32,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct VramStatus {
    pub total_mb: u64,
    pub used_mb: u64,
    pub available_mb: u64,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct ResourceRequest {
    pub requesting_peer_id: String,
    pub model_name: String,
    pub task_description: String,
    pub session_id: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct PeerInferenceRequest {
    pub session_id: String,
    pub model_id: String,
    pub prompt: String,
}

fn estimate_vram_mb(model_name: &str, provider_type: &str) -> u32 {
    if !matches!(provider_type, "ollama" | "lm_studio" | "llama_cpp" | "vllm") {
        return 0; // API/cloud models consume no local VRAM
    }
    let lower = model_name.to_lowercase();
    if lower.contains("70b") || lower.contains("72b") || lower.contains("65b") {
        return 38_000;
    }
    if lower.contains("34b") || lower.contains("35b") {
        return 20_000;
    }
    if lower.contains("13b") || lower.contains("14b") {
        return 8_500;
    }
    if lower.contains("8b") || lower.contains("9b") {
        return 5_500;
    }
    if lower.contains("7b") {
        return 4_500;
    }
    if lower.contains("3b") {
        return 2_200;
    }
    if lower.contains("1b") || lower.contains("0.5b") {
        return 1_000;
    }
    4_096
}

#[tauri::command]
pub async fn get_vram_status() -> Result<VramStatus, String> {
    #[cfg(windows)]
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    #[cfg(windows)]
    const CREATE_NO_WINDOW: u32 = 0x08000000;

    // nvidia-smi gives total + used + free accurately with no 4 GB WMI cap
    let mut nsmi = Command::new("nvidia-smi");
    nsmi.args([
        "--query-gpu=memory.total,memory.used,memory.free",
        "--format=csv,noheader,nounits",
    ]);
    #[cfg(windows)]
    {
        nsmi.creation_flags(CREATE_NO_WINDOW);
    }
    if let Ok(out) = nsmi.output() {
        let text = String::from_utf8_lossy(&out.stdout);
        for line in text.lines() {
            let parts: Vec<&str> = line.split(',').collect();
            if parts.len() >= 3 {
                let total: u64 = parts[0].trim().parse().unwrap_or(0);
                let used: u64 = parts[1].trim().parse().unwrap_or(0);
                let free: u64 = parts[2].trim().parse().unwrap_or(0);
                if total > 0 {
                    return Ok(VramStatus {
                        total_mb: total,
                        used_mb: used,
                        available_mb: free,
                    });
                }
            }
        }
    }

    // WMI fallback: total only, treat all as available (AMD/Intel GPUs, no nvidia-smi)
    let mut wmi = Command::new("powershell");
    wmi.args([
        "-NoProfile",
        "-NonInteractive",
        "-WindowStyle",
        "Hidden",
        "-Command",
        "Get-CimInstance Win32_VideoController | ForEach-Object { $_.AdapterRAM }",
    ]);
    #[cfg(windows)]
    {
        wmi.creation_flags(CREATE_NO_WINDOW);
    }
    if let Ok(out) = wmi.output() {
        let text = String::from_utf8_lossy(&out.stdout);
        for line in text.lines() {
            let bytes: u64 = line.trim().parse().unwrap_or(0);
            let mb = bytes / (1024 * 1024);
            if mb >= 512 {
                return Ok(VramStatus {
                    total_mb: mb,
                    used_mb: 0,
                    available_mb: mb,
                });
            }
        }
    }

    Ok(VramStatus {
        total_mb: 0,
        used_mb: 0,
        available_mb: 0,
    })
}

#[tauri::command]
pub async fn request_peer_resource(
    app: AppHandle,
    state: State<'_, AppState>,
    ts: State<'_, Arc<Mutex<TransportState>>>,
    _peer_id: String,
    model_name: String,
    task_description: String,
    session_id: String,
) -> Result<(), String> {
    let pool = (*state.inner().pool).clone();
    let local_peer_id: Option<String> =
        sqlx::query_scalar("SELECT peer_id FROM p2p_peers WHERE display_name = 'Me' LIMIT 1")
            .fetch_optional(&pool)
            .await
            .map_err(|e| format!("DB Error: {}", e))?;

    let req = ResourceRequest {
        requesting_peer_id: local_peer_id.unwrap_or_default(),
        model_name,
        task_description,
        session_id: session_id.clone(),
    };

    let payload = serde_json::to_string(&req).map_err(|e| e.to_string())?;
    let envelope = P2PEnvelope {
        msg_type: "resource_request".to_string(),
        payload,
    };
    send_control_message(&*ts, &envelope).await?;
    let _ = app.emit("p2p:resource_request_sent", session_id);
    Ok(())
}

#[tauri::command]
pub async fn grant_peer_resource(
    ts: State<'_, Arc<Mutex<TransportState>>>,
    session_id: String,
) -> Result<(), String> {
    // Register consent so handle_peer_inference_inner will accept future requests
    crate::commands::p2p::transport::add_granted_session(&session_id);

    let payload = serde_json::json!({ "session_id": session_id }).to_string();
    let envelope = P2PEnvelope {
        msg_type: "resource_granted".to_string(),
        payload,
    };
    send_control_message(&*ts, &envelope).await
}

#[tauri::command]
pub async fn deny_peer_resource(
    ts: State<'_, Arc<Mutex<TransportState>>>,
    session_id: String,
) -> Result<(), String> {
    // Ensure session is not in the granted set
    crate::commands::p2p::transport::remove_granted_session(&session_id);

    let payload = serde_json::json!({ "session_id": session_id }).to_string();
    let envelope = P2PEnvelope {
        msg_type: "resource_denied".to_string(),
        payload,
    };
    send_control_message(&*ts, &envelope).await
}

#[tauri::command]
pub async fn invoke_peer_inference(
    ts: State<'_, Arc<Mutex<TransportState>>>,
    session_id: String,
    model_id: String,
    prompt: String,
) -> Result<(), String> {
    let req = PeerInferenceRequest {
        session_id: session_id.clone(),
        model_id,
        prompt,
    };
    let payload = serde_json::to_string(&req).map_err(|e| e.to_string())?;
    let envelope = P2PEnvelope {
        msg_type: "peer_inference_request".to_string(),
        payload,
    };
    send_control_message(&*ts, &envelope).await
}

#[tauri::command]
pub async fn cancel_peer_inference(
    ts: State<'_, Arc<Mutex<TransportState>>>,
    session_id: String,
) -> Result<(), String> {
    let payload = serde_json::json!({ "session_id": session_id }).to_string();
    let envelope = P2PEnvelope {
        msg_type: "peer_inference_cancel".to_string(),
        payload,
    };
    send_control_message(&*ts, &envelope).await
}

#[tauri::command]
pub async fn broadcast_available_models(
    app: AppHandle,
    state: State<'_, AppState>,
    ts: State<'_, Arc<Mutex<TransportState>>>,
) -> Result<(), String> {
    let pool = (*state.inner().pool).clone();
    let rows = sqlx::query(
        "SELECT id, display_name, model_name, provider_type FROM models WHERE enabled = 1",
    )
    .fetch_all(&pool)
    .await
    .map_err(|e| format!("DB Error: {}", e))?;

    let vram = get_vram_status().await?;
    let mut payload: Vec<PeerModelAdvertisement> = Vec::new();

    for r in rows {
        use sqlx::Row;
        let provider_type: String = r.try_get("provider_type").unwrap_or_default();
        let model_name: String = r.try_get("model_name").unwrap_or_default();
        let required_mb = estimate_vram_mb(&model_name, &provider_type);

        // Include API models (0 VRAM required) and local models where headroom exists
        if required_mb == 0 || vram.available_mb >= required_mb as u64 {
            payload.push(PeerModelAdvertisement {
                model_id: r.try_get("id").unwrap_or_default(),
                display_name: r.try_get("display_name").unwrap_or_default(),
                model_name,
                provider_type,
                vram_required_mb: required_mb,
                vram_available_mb: vram.available_mb as u32,
            });
        }
    }

    let json = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
    let envelope = P2PEnvelope {
        msg_type: "peer_models".to_string(),
        payload: json,
    };
    send_control_message(&*ts, &envelope).await?;
    let _ = app.emit("p2p:models_broadcast", payload.len());
    Ok(())
}
