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
    pub vram_estimate_basis: String,
    pub vram_available_basis: String,
    pub compatibility_status: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct VramStatus {
    pub total_mb: u64,
    pub used_mb: u64,
    pub available_mb: u64,
    pub available_is_measured: bool,
    pub measurement_source: String,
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

const LOCAL_VRAM_ESTIMATE_BASIS: &str =
    "estimated from parameter tag and quantization; includes baseline KV/context and fragmentation allowance";
const COMPATIBILITY_NOT_VERIFIED: &str =
    "not_verified: tokenizer and runtime compatibility are not probed";

pub(crate) fn estimate_vram_mb(model_name: &str, provider_type: &str) -> u32 {
    if !matches!(provider_type, "ollama" | "lm_studio" | "llama_cpp" | "vllm") {
        return 0; // API/cloud models consume no local VRAM
    }
    let lower = model_name.to_lowercase();
    let params_b = regex::Regex::new(r"(?:^|[-_:])(\d+(?:\.\d+)?)b")
        .ok()
        .and_then(|pattern| pattern.captures(&lower))
        .and_then(|captures| captures.get(1))
        .and_then(|value| value.as_str().parse::<f64>().ok())
        .unwrap_or(7.0);

    // Unknown quantization is treated like q8 instead of optimistically assuming q4.
    let weight_mb_per_b = if lower.contains("q2") {
        384.0
    } else if lower.contains("q3") {
        480.0
    } else if lower.contains("q4") {
        576.0
    } else if lower.contains("q5") {
        704.0
    } else if lower.contains("q6") {
        832.0
    } else {
        1_088.0
    };
    let weight_mb = (params_b * weight_mb_per_b).ceil() as u32;

    // Context length is not advertised by the model table. Budget a baseline KV cache
    // plus fragmentation instead of claiming a weight-only estimate is measured fit.
    let runtime_allowance_mb = (weight_mb / 10).max(1_024);
    weight_mb.saturating_add(runtime_allowance_mb)
}

fn parse_nvidia_smi_status(text: &str) -> Option<VramStatus> {
    for line in text.lines() {
        let parts: Vec<&str> = line.split(',').collect();
        if parts.len() >= 3 {
            let total: u64 = parts[0].trim().parse().ok()?;
            let used: u64 = parts[1].trim().parse().ok()?;
            let free: u64 = parts[2].trim().parse().ok()?;
            if total > 0 {
                return Some(VramStatus {
                    total_mb: total,
                    used_mb: used,
                    available_mb: free,
                    available_is_measured: true,
                    measurement_source: "nvidia-smi".to_string(),
                });
            }
        }
    }
    None
}

fn parse_wmi_total_status(text: &str) -> Option<VramStatus> {
    for line in text.lines() {
        let bytes: u64 = line.trim().parse().unwrap_or(0);
        let mb = bytes / (1024 * 1024);
        if mb >= 512 {
            return Some(VramStatus {
                total_mb: mb,
                used_mb: 0,
                available_mb: 0,
                available_is_measured: false,
                measurement_source: "wmi_total_only".to_string(),
            });
        }
    }
    None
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
        if let Some(status) = parse_nvidia_smi_status(&text) {
            return Ok(status);
        }
    }

    // WMI fallback: total only (AMD/Intel GPUs, no nvidia-smi). Never claim that
    // adapter total is confirmed free capacity because WMI cannot measure usage.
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
        if let Some(status) = parse_wmi_total_status(&text) {
            return Ok(status);
        }
    }

    Ok(VramStatus {
        total_mb: 0,
        used_mb: 0,
        available_mb: 0,
        available_is_measured: false,
        measurement_source: "unavailable".to_string(),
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
        if required_mb == 0
            || (vram.available_is_measured && vram.available_mb >= required_mb as u64)
        {
            payload.push(PeerModelAdvertisement {
                model_id: r.try_get("id").unwrap_or_default(),
                display_name: r.try_get("display_name").unwrap_or_default(),
                model_name,
                provider_type,
                vram_required_mb: required_mb,
                vram_available_mb: vram.available_mb.min(u32::MAX as u64) as u32,
                vram_estimate_basis: if required_mb == 0 {
                    "not_applicable: remote API model".to_string()
                } else {
                    LOCAL_VRAM_ESTIMATE_BASIS.to_string()
                },
                vram_available_basis: vram.measurement_source.clone(),
                compatibility_status: COMPATIBILITY_NOT_VERIFIED.to_string(),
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nvidia_measurement_preserves_used_and_free_memory() {
        let status = parse_nvidia_smi_status("16384, 7168, 9216\n").expect("NVIDIA fixture");
        assert_eq!(status.total_mb, 16_384);
        assert_eq!(status.used_mb, 7_168);
        assert_eq!(status.available_mb, 9_216);
        assert!(status.available_is_measured);
        assert_eq!(status.measurement_source, "nvidia-smi");
    }

    #[test]
    fn amd_or_intel_wmi_total_is_not_advertised_as_available_memory() {
        let status = parse_wmi_total_status("8589934592\n").expect("WMI fixture");
        assert_eq!(status.total_mb, 8_192);
        assert_eq!(status.used_mb, 0);
        assert_eq!(status.available_mb, 0);
        assert!(!status.available_is_measured);
        assert_eq!(status.measurement_source, "wmi_total_only");
    }

    #[test]
    fn quantization_changes_local_model_vram_estimate() {
        let q4 = estimate_vram_mb("llama3.1:8b-instruct-q4_K_M", "ollama");
        let q8 = estimate_vram_mb("llama3.1:8b-instruct-q8_0", "ollama");
        assert!(q4 < q8);
    }

    #[test]
    fn remote_models_do_not_claim_local_vram() {
        assert_eq!(estimate_vram_mb("cloud-model", "openrouter"), 0);
    }
}
