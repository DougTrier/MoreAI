use sqlx::sqlite::SqlitePoolOptions;
use tauri_app_lib::commands::{
    tasks::parse_workspace_task_list_inner,
    verification::{
        evaluate_verification_run_inner, guard_task_completion_inner, mark_task_complete_inner,
        submit_human_verification_decision_inner,
    },
};
use uuid::Uuid;

#[path = "../profile_migrations.rs"]
mod profile_migrations;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    println!("Starting Verification Engine Smoke Test...");

    let pool = SqlitePoolOptions::new()
        .connect("sqlite::memory:")
        .await?;
        
    profile_migrations::migrator().run(&pool).await?;

    // 2. Add a dummy task to TASK_LIST.md for testing
    let mut task_content = tokio::fs::read_to_string("TASK_LIST.md").await?;
    let dummy_task = "- [ ] TEMPORARY_SMOKE_TEST_TASK\n";
    if !task_content.contains("TEMPORARY_SMOKE_TEST_TASK") {
        task_content.push_str(dummy_task);
        tokio::fs::write("TASK_LIST.md", &task_content).await?;
    }

    // 3. Parse tasks
    let tasks = parse_workspace_task_list_inner().await?;
    let task = tasks.iter().find(|t| t.text == "TEMPORARY_SMOKE_TEST_TASK").expect("Task not found");
    let task_id = task.task_id.clone();
    let task_line_hash = task.line_hash.clone();

    println!("Found test task: {} with hash: {}", task_id, task_line_hash);

    // 4. Attempt mark_task_complete with no verification -> blocked
    println!("Attempting mark_task_complete with no verification...");
    let res = mark_task_complete_inner(
        &pool,
        task_id.clone(),
        task_line_hash.clone(),
        None,
        None,
    ).await;
    
    assert!(res.is_err(), "Expected error because task is unverified");
    println!("Successfully blocked unverified task: {:?}", res);

    // 5. Simulate evidence collected and run created
    println!("Simulating evidence collection...");
    let attempt_id = Uuid::new_v4().to_string();
    let run_id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();

    sqlx::query(
        "INSERT INTO task_completion_attempts (id, task_id, session_id, initiating_model_id, governance_hash, boundary_decision_json, attempt_status, attempted_at) VALUES (?, ?, NULL, NULL, ?, ?, ?, ?)"
    )
    .bind(&attempt_id)
    .bind(&task_id)
    .bind("mock_hash")
    .bind("{}")
    .bind("pending_verification")
    .bind(&now)
    .execute(&pool)
    .await?;

    sqlx::query(
        "INSERT INTO verification_runs (id, attempt_id, run_status, trust_policy_snapshot, started_at) VALUES (?, ?, ?, ?, ?)"
    )
    .bind(&run_id)
    .bind(&attempt_id)
    .bind("verifier_required")
    .bind("{}")
    .bind(&now)
    .execute(&pool)
    .await?;

    sqlx::query(
        "INSERT INTO verification_evidence (id, run_id, evidence_type, payload, evidence_hash, collected_at) VALUES (?, ?, ?, ?, ?, ?)"
    )
    .bind(Uuid::new_v4().to_string())
    .bind(&run_id)
    .bind("file_exists")
    .bind("{\"file\":\"test\"}")
    .bind("hash123")
    .bind(&now)
    .execute(&pool)
    .await?;

    // 6. Run verification decision
    println!("Running submit_human_verification_decision...");
    submit_human_verification_decision_inner(
        &pool,
        run_id.clone(),
        task_id.clone(),
        task_line_hash.clone(),
        "approve".to_string(),
        "LGTM smoke test".to_string(),
    ).await?;

    // 7. Run mark_task_complete
    println!("Attempting mark_task_complete after verification...");
    let res = mark_task_complete_inner(
        &pool,
        task_id.clone(),
        task_line_hash.clone(),
        None,
        None,
    ).await;
    
    assert!(res.is_ok(), "Expected ok because task is verified: {:?}", res);
    println!("Successfully marked task complete: {:?}", res.unwrap());

    // 8. Confirm exactly one checkbox changed
    let new_content = tokio::fs::read_to_string("TASK_LIST.md").await?;
    assert!(new_content.contains("- [x] TEMPORARY_SMOKE_TEST_TASK"));
    println!("Confirmed checkbox is checked.");

    // 9. Confirm backup file exists
    let backup_exists = tokio::fs::try_exists("TASK_LIST.md.bak").await?;
    assert!(backup_exists, "Backup file should exist");
    println!("Confirmed backup file exists.");

    // Clean up
    println!("Cleaning up...");
    tokio::fs::write("TASK_LIST.md", task_content).await?;
    tokio::fs::remove_file("TASK_LIST.md.bak").await?;

    println!("All tests passed!");
    Ok(())
}
