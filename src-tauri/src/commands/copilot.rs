use tauri::command;
use crate::adapters::windows_copilot_adapter::WindowsCopilotAdapter;

#[command]
pub async fn execute_copilot_single_turn(prompt: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let adapter = WindowsCopilotAdapter::new().map_err(|e| e.to_string())?;
        adapter.execute_single_turn(&prompt).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?
}
