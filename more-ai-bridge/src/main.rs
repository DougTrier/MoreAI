use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use std::process::Stdio;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

#[derive(Clone, serde::Serialize)]
struct ProgressPayload {
    message: String,
    percentage: f32,
    status: String,
}

#[tauri::command]
async fn generate_music_cmd(
    app: AppHandle,
    prompt: String,
    duration: u32,
) -> Result<String, String> {
    let output_dir = "./outputs/music";
    
    // Spawn the python worker as a child process
    let mut child = Command::new("python")
        .arg("local_workers/ace_step_worker.py")
        .arg("--prompt").arg(&prompt)
        .arg("--duration").arg(duration.to_string())
        .arg("--outdir").arg(output_dir)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to spawn worker: {}", e))?;

    let stdout = child.stdout.take().unwrap();
    let mut reader = BufReader::new(stdout).lines();

    // Stream lines back to the frontend via Tauri events
    while let Ok(Some(line)) = reader.next_line().await {
        if let Ok(json) = serde_json::from_str::<serde_json::Value>(&line) {
            app.emit("music_generation_progress", json).map_err(|e| e.to_string())?;
        }
    }

    let status = child.wait().await.map_err(|e| e.to_string())?;
    if status.success() {
        Ok(format!("{}/final_output.wav", output_dir))
    } else {
        Err("Worker process failed".into())
    }
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![generate_music_cmd])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}