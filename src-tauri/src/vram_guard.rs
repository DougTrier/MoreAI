// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! vram_guard.rs — VRAM Guard Background Task
//! =========================================================
//! Implements ResourceBudgetManager (AI-21) to constantly monitor VRAM
//! pressure and demote lanes to CPU if the budget is breached,
//! preventing Out of Memory (OOM) crashes without blocking execution (AI-15).

use crate::commands::hardware_scan::read_gpu_info;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use tokio::sync::mpsc;
use tokio::time::{sleep, Duration};

const POLL_INTERVAL_SECS: u64 = 5;
const PRESSURE_THRESHOLD_MB: u32 = 600;
const RECOVERY_THRESHOLD_MB: u32 = 1500;
const RECOVERY_HOLD_SECS: u64 = 30;

#[derive(Clone, Serialize, Deserialize)]
pub struct VramGuardPressureEvent {
    pub free_mb: u32,
    pub action: String,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct VramGuardRecoveredEvent {
    pub free_mb: u32,
}

pub struct VramGuardHandle {
    stop_tx: mpsc::Sender<()>,
}

pub struct VramGuardState {
    pub handle: tokio::sync::Mutex<Option<VramGuardHandle>>,
}

impl VramGuardState {
    pub fn new() -> Self {
        Self {
            handle: tokio::sync::Mutex::new(None),
        }
    }
}

pub fn start_vram_guard(app: AppHandle, has_gpu: bool) -> Option<VramGuardHandle> {
    if !has_gpu {
        return None;
    }

    let (stop_tx, mut stop_rx) = mpsc::channel(1);

    tokio::spawn(async move {
        let mut consecutive_recovered_polls = 0;
        let mut had_pressure = false;
        let required_polls = RECOVERY_HOLD_SECS / POLL_INTERVAL_SECS;

        loop {
            tokio::select! {
                _ = stop_rx.recv() => {
                    break;
                }
                _ = sleep(Duration::from_secs(POLL_INTERVAL_SECS)) => {
                    let (_, free_vram, detected_gpu, _) = tokio::task::spawn_blocking(read_gpu_info).await.unwrap_or((0, 0, false, None));

                    if !detected_gpu {
                        continue;
                    }

                    if free_vram < PRESSURE_THRESHOLD_MB {
                        consecutive_recovered_polls = 0;
                        had_pressure = true;

                        let payload = VramGuardPressureEvent {
                            free_mb: free_vram,
                            action: "demoting_lane".to_string(),
                        };
                        let _ = app.emit("vram_guard:pressure", payload);
                    } else if had_pressure && free_vram > RECOVERY_THRESHOLD_MB {
                        consecutive_recovered_polls += 1;
                        if consecutive_recovered_polls >= required_polls {
                            let payload = VramGuardRecoveredEvent {
                                free_mb: free_vram,
                            };
                            let _ = app.emit("vram_guard:recovered", payload);
                            // Avoid firing it constantly, reset
                            consecutive_recovered_polls = 0;
                            had_pressure = false;
                        }
                    } else {
                        consecutive_recovered_polls = 0;
                    }
                }
            }
        }
    });

    Some(VramGuardHandle { stop_tx })
}

impl VramGuardHandle {
    pub async fn stop(&self) {
        let _ = self.stop_tx.send(()).await;
    }
}
