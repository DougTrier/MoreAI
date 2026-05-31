#[tokio::main]
async fn main() {
    match tauri_app_lib::commands::governance::get_governance_state() {
        Ok(state) => {
            println!("Governance Valid: {}", state.is_valid);
            if !state.is_valid {
                println!("Error: {:?}", state.error_message);
                for file in state.files {
                    if !file.is_valid {
                        println!(
                            "Invalid file: {}, error: {:?}",
                            file.name, file.error_message
                        );
                    }
                }
            }
        }
        Err(e) => println!("Failed to get governance state: {}", e),
    }
}
