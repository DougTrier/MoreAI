// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use chrono::Utc;
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

#[derive(Serialize, Deserialize, Debug)]
pub struct DecisionResult {
    pub run_id: String,
    pub final_state: String,
    pub requires_verifier: bool,
    pub reason: String,
}

#[tauri::command]
pub async fn evaluate_verification_run(
    state: tauri::State<'_, crate::AppState>,
    run_id: String,
    model_id: Option<String>,
    source_class: Option<String>,
) -> Result<DecisionResult, String> {
    evaluate_verification_run_inner(&*state.pool, run_id, model_id, source_class).await
}

pub async fn evaluate_verification_run_inner(
    pool: &SqlitePool,
    run_id: String,
    model_id: Option<String>,
    source_class: Option<String>,
) -> Result<DecisionResult, String> {
    // 1. Load Trust Policy
    let trust_config = crate::commands::governance::get_model_trust_state()
        .map_err(|e| format!("Governance error: {}", e))?;

    let policy = if let (Some(ref m_id), Some(ref s_class)) = (&model_id, &source_class) {
        trust_config
            .model_overrides
            .get(m_id)
            .or_else(|| trust_config.source_class_policies.get(s_class))
            .unwrap_or(&trust_config.default_policy)
            .clone()
    } else {
        trust_config.default_policy.clone()
    };

    // 2. Snapshot the policy to the run
    let snapshot = serde_json::to_string(&policy).unwrap_or_default();
    sqlx::query("UPDATE verification_runs SET trust_policy_snapshot = ? WHERE id = ?")
        .bind(&snapshot)
        .bind(&run_id)
        .execute(pool)
        .await
        .map_err(|e| format!("DB Error: {}", e))?;

    // 3. Evaluate basic completion capability
    if !policy.can_mark_tasks_complete {
        transition_run_state(pool, &run_id, "rejected").await?;
        return Ok(DecisionResult {
            run_id,
            final_state: "rejected".into(),
            requires_verifier: false,
            reason: "Model trust policy prohibits marking tasks complete.".into(),
        });
    }

    // 4. Validate evidence existence
    let evidence_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM verification_evidence WHERE run_id = ?")
            .bind(&run_id)
            .fetch_one(pool)
            .await
            .map_err(|e| format!("DB Error: {}", e))?;

    if evidence_count == 0 {
        transition_run_state(pool, &run_id, "rejected").await?;
        return Ok(DecisionResult {
            run_id,
            final_state: "rejected".into(),
            requires_verifier: false,
            reason: "No evidence collected. Cannot verify empty proof.".into(),
        });
    }

    // 5. Check if verifier is required based on risk
    let is_high_risk = policy.risk_level == crate::commands::governance::RiskLevel::High;
    if policy.requires_verifier || is_high_risk {
        transition_run_state(pool, &run_id, "verifier_required").await?;
        return Ok(DecisionResult {
            run_id,
            final_state: "verifier_required".into(),
            requires_verifier: true,
            reason: "High risk or policy mandate requires independent verification.".into(),
        });
    }

    // 6. If low risk and evidence exists, transition to verified
    transition_run_state(pool, &run_id, "verified").await?;
    let now = Utc::now().to_rfc3339();
    sqlx::query("UPDATE verification_runs SET completed_at = ? WHERE id = ?")
        .bind(&now)
        .bind(&run_id)
        .execute(pool)
        .await
        .map_err(|e| format!("DB Error: {}", e))?;

    Ok(DecisionResult {
        run_id,
        final_state: "verified".into(),
        requires_verifier: false,
        reason: "Evidence accepted automatically based on trust policy.".into(),
    })
}

async fn transition_run_state(
    pool: &SqlitePool,
    run_id: &str,
    new_state: &str,
) -> Result<(), String> {
    sqlx::query("UPDATE verification_runs SET run_status = ? WHERE id = ?")
        .bind(new_state)
        .bind(run_id)
        .execute(pool)
        .await
        .map_err(|e| format!("DB Error: {}", e))?;
    Ok(())
}

#[derive(Serialize, Deserialize, Debug)]
pub struct GuardResult {
    pub allowed: bool,
    pub reason: String,
    pub attempt_id: String,
}

#[tauri::command]
pub async fn guard_task_completion(
    state: tauri::State<'_, crate::AppState>,
    task_id: String,
    task_line_hash: String,
    session_id: Option<String>,
    initiating_model_id: Option<String>,
) -> Result<GuardResult, String> {
    guard_task_completion_inner(
        &*state.pool,
        task_id,
        task_line_hash,
        session_id,
        initiating_model_id,
    )
    .await
}

pub async fn guard_task_completion_inner(
    pool: &SqlitePool,
    task_id: String,
    task_line_hash: String,
    session_id: Option<String>,
    initiating_model_id: Option<String>,
) -> Result<GuardResult, String> {
    let attempt_id = uuid::Uuid::new_v4().to_string();
    let attempted_at = Utc::now().to_rfc3339();

    // Phase 4E: Enforce MarkComplete capability
    if let Some(ref m_id) = initiating_model_id {
        let policy = crate::commands::governance::evaluate_trust_policy(pool, m_id).await?;
        if !policy.can_mark_tasks_complete {
            let reason = "Trust policy violation: model is not authorized to mark tasks complete."
                .to_string();
            record_attempt(
                pool,
                &attempt_id,
                &task_id,
                &session_id,
                &initiating_model_id,
                "governance_hash",
                "{}",
                "rejected",
                &attempted_at,
            )
            .await?;
            return Ok(GuardResult {
                allowed: false,
                reason,
                attempt_id,
            });
        }
        if let Err(e) = crate::commands::governance::evaluate_action_permission(
            pool,
            m_id,
            crate::commands::governance::AllowedAction::MarkComplete,
        )
        .await
        {
            record_attempt(
                pool,
                &attempt_id,
                &task_id,
                &session_id,
                &initiating_model_id,
                "governance_hash",
                "{}",
                "rejected",
                &attempted_at,
            )
            .await?;
            return Ok(GuardResult {
                allowed: false,
                reason: e,
                attempt_id,
            });
        }
    }

    // H-006: Use real governance hash for audit integrity.
    let governance_hash_owned = match crate::commands::governance::get_governance_state() {
        Ok(gs) => gs.hash.unwrap_or_else(|| "hash_unavailable".to_string()),
        Err(_) => "hash_unavailable".to_string(),
    };
    let governance_hash = governance_hash_owned.as_str();
    let boundary_decision = "{}";

    let parsed_tasks = crate::commands::tasks::parse_workspace_task_list_inner().await?;
    let task = parsed_tasks.iter().find(|t| t.task_id == task_id);

    let task = match task {
        Some(t) => t,
        None => {
            let reason = "Task ID not found in TASK_LIST.md".to_string();
            record_attempt(
                pool,
                &attempt_id,
                &task_id,
                &session_id,
                &initiating_model_id,
                governance_hash,
                boundary_decision,
                "rejected",
                &attempted_at,
            )
            .await?;
            return Ok(GuardResult {
                allowed: false,
                reason,
                attempt_id,
            });
        }
    };

    if task.is_complete {
        let reason = "Task is already marked complete. Skipping redundant completion.".to_string();
        record_attempt(
            pool,
            &attempt_id,
            &task_id,
            &session_id,
            &initiating_model_id,
            governance_hash,
            boundary_decision,
            "rejected",
            &attempted_at,
        )
        .await?;
        return Ok(GuardResult {
            allowed: false,
            reason,
            attempt_id,
        });
    }

    if task.line_hash != task_line_hash {
        let reason =
            "Task text hash mismatch. The checklist item has been modified since it was read."
                .to_string();
        record_attempt(
            pool,
            &attempt_id,
            &task_id,
            &session_id,
            &initiating_model_id,
            governance_hash,
            boundary_decision,
            "rejected",
            &attempted_at,
        )
        .await?;
        return Ok(GuardResult {
            allowed: false,
            reason,
            attempt_id,
        });
    }

    // Check if there's an existing verified run for this task_id.
    let verified_runs_count: i64 = sqlx::query_scalar(
        r#"
        SELECT COUNT(*) 
        FROM verification_runs r
        JOIN task_completion_attempts a ON a.id = r.attempt_id
        WHERE a.task_id = ? AND r.run_status = 'verified'
        "#,
    )
    .bind(&task_id)
    .fetch_one(pool)
    .await
    .unwrap_or(0);

    if verified_runs_count == 0 {
        let reason = "Task completion blocked: No 'verified' verification run exists for this task. Evidence missing or verifier required.".to_string();
        record_attempt(
            pool,
            &attempt_id,
            &task_id,
            &session_id,
            &initiating_model_id,
            governance_hash,
            boundary_decision,
            "rejected",
            &attempted_at,
        )
        .await?;
        return Ok(GuardResult {
            allowed: false,
            reason,
            attempt_id,
        });
    }

    // Allowed
    let reason = "Verification check passed. Task is allowed to be marked complete.".to_string();
    record_attempt(
        pool,
        &attempt_id,
        &task_id,
        &session_id,
        &initiating_model_id,
        governance_hash,
        boundary_decision,
        "verified",
        &attempted_at,
    )
    .await?;

    Ok(GuardResult {
        allowed: true,
        reason,
        attempt_id,
    })
}

async fn record_attempt(
    pool: &SqlitePool,
    id: &str,
    task_id: &str,
    session_id: &Option<String>,
    model_id: &Option<String>,
    gov_hash: &str,
    bounds: &str,
    status: &str,
    time: &str,
) -> Result<(), String> {
    sqlx::query(
        r#"
        INSERT INTO task_completion_attempts 
        (id, task_id, session_id, initiating_model_id, governance_hash, boundary_decision_json, attempt_status, attempted_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        "#
    )
    .bind(id)
    .bind(task_id)
    .bind(session_id)
    .bind(model_id)
    .bind(gov_hash)
    .bind(bounds)
    .bind(status)
    .bind(time)
    .execute(pool)
    .await
    .map_err(|e| format!("DB Error: {}", e))?;
    Ok(())
}

#[derive(sqlx::FromRow, serde::Serialize, serde::Deserialize, Debug)]
pub struct PendingVerification {
    pub run_id: String,
    pub task_id: String,
    pub evidence_type: String,
    pub evidence_payload: String,
    pub evidence_hash: String,
}

#[tauri::command]
pub async fn get_pending_verifications(
    state: tauri::State<'_, crate::AppState>,
) -> Result<Vec<PendingVerification>, String> {
    let records = sqlx::query_as::<_, PendingVerification>(
        r#"
        SELECT 
            r.id as run_id, 
            a.task_id,
            e.evidence_type,
            e.payload as evidence_payload,
            e.evidence_hash
        FROM verification_runs r
        JOIN task_completion_attempts a ON a.id = r.attempt_id
        JOIN verification_evidence e ON e.run_id = r.id
        WHERE r.run_status = 'verifier_required'
        "#,
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| format!("DB Error: {}", e))?;

    Ok(records)
}

#[tauri::command]
pub async fn submit_human_verification_decision(
    state: tauri::State<'_, crate::AppState>,
    run_id: String,
    task_id: String,
    task_line_hash: String,
    decision: String,
    reason: String,
) -> Result<(), String> {
    submit_human_verification_decision_inner(
        &*state.pool,
        run_id,
        task_id,
        task_line_hash,
        decision,
        reason,
    )
    .await
}

pub async fn submit_human_verification_decision_inner(
    pool: &SqlitePool,
    run_id: String,
    task_id: String,
    task_line_hash: String,
    decision: String,
    reason: String,
) -> Result<(), String> {
    let parsed_tasks = crate::commands::tasks::parse_workspace_task_list_inner().await?;
    let task = parsed_tasks.iter().find(|t| t.task_id == task_id);
    if let Some(t) = task {
        if t.line_hash != task_line_hash {
            return Err(
                "Task text hash mismatch. Task was modified since evidence was collected.".into(),
            );
        }
    } else {
        return Err("Task ID not found in TASK_LIST.md".into());
    }

    let decision_id = uuid::Uuid::new_v4().to_string();
    let decided_at = chrono::Utc::now().to_rfc3339();

    sqlx::query(
        r#"
        INSERT INTO verification_decisions (id, run_id, verifier_type, verifier_id, decision, reason, decided_at)
        VALUES (?, ?, 'human', 'HUMAN', ?, ?, ?)
        "#
    )
    .bind(&decision_id)
    .bind(&run_id)
    .bind(&decision)
    .bind(&reason)
    .bind(&decided_at)
    .execute(pool)
    .await
    .map_err(|e| format!("DB Error: {}", e))?;

    let new_run_status = if decision == "approve" {
        "verified"
    } else {
        "rejected"
    };

    sqlx::query("UPDATE verification_runs SET run_status = ?, completed_at = ? WHERE id = ?")
        .bind(new_run_status)
        .bind(&decided_at)
        .bind(&run_id)
        .execute(pool)
        .await
        .map_err(|e| format!("DB Error: {}", e))?;

    Ok(())
}

#[derive(serde::Serialize, serde::Deserialize, Debug)]
pub struct ModelVerifierResponse {
    pub decision: String,
    pub reason: String,
    pub confidence: u8,
}

#[tauri::command]
pub async fn submit_model_verification_decision(
    state: tauri::State<'_, crate::AppState>,
    run_id: String,
    task_id: String,
    task_line_hash: String,
    verifier_model_id: String,
    verifier_source_class: String,
    structured_payload: String,
) -> Result<(), String> {
    submit_model_verification_decision_inner(
        &*state.pool,
        run_id,
        task_id,
        task_line_hash,
        verifier_model_id,
        verifier_source_class,
        structured_payload,
    )
    .await
}

/// H-009: Permitted verifier source classes. online_api/local_llm/local_api/bridge_node may
/// verify. test_adapter and p2p_friend_share are structurally disqualified. unknown/any other
/// class is rejected as unrecognised. The check runs before trust-policy evaluation so that
/// structurally-ineligible classes are rejected even if a trust policy file grants Verify.
fn check_verifier_source_class(source_class: &str) -> Result<(), String> {
    match source_class {
        "online_api" | "local_llm" | "local_api" | "bridge_node" => Ok(()),
        "test_adapter" => Err("test_adapter is not permitted to act as a verifier.".to_string()),
        "p2p_friend_share" => {
            Err("p2p_friend_share is not permitted to act as a verifier.".to_string())
        }
        other => Err(format!(
            "source_class '{}' is not in the permitted verifier set.",
            other
        )),
    }
}

pub async fn submit_model_verification_decision_inner(
    pool: &SqlitePool,
    run_id: String,
    task_id: String,
    task_line_hash: String,
    verifier_model_id: String,
    _verifier_source_class: String,
    structured_payload: String,
) -> Result<(), String> {
    let parsed_tasks = crate::commands::tasks::parse_workspace_task_list_inner().await?;
    let task = parsed_tasks.iter().find(|t| t.task_id == task_id);
    if let Some(t) = task {
        if t.line_hash != task_line_hash {
            return Err(
                "Task text hash mismatch. Task was modified since evidence was collected.".into(),
            );
        }
    } else {
        return Err("Task ID not found in TASK_LIST.md".into());
    }

    // H-009: Fetch actual source_class from DB — never trust caller-supplied value.
    let verifier_sc: String = sqlx::query_scalar("SELECT source_class FROM models WHERE id = ?")
        .bind(&verifier_model_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| format!("DB error looking up verifier source_class: {}", e))?
        .unwrap_or_else(|| "unknown".to_string());

    check_verifier_source_class(&verifier_sc)?;

    // M-005: Wrap trust violations in explicit TrierError — never propagate raw String.
    if let Err(e) = crate::commands::governance::evaluate_action_permission(
        pool,
        &verifier_model_id,
        crate::commands::governance::AllowedAction::Verify,
    )
    .await
    {
        return Err(crate::error::TrierError::new(
            "TRUST_POLICY_VIOLATION",
            crate::error::ErrorSeverity::High,
            "Trust Policy Blocked",
            &e,
        )
        .with_resource(&verifier_model_id)
        .to_string_err());
    }

    let initiating_model_id: Option<String> = sqlx::query_scalar(
        r#"
        SELECT a.initiating_model_id 
        FROM verification_runs r
        JOIN task_completion_attempts a ON a.id = r.attempt_id
        WHERE r.id = ?
        "#,
    )
    .bind(&run_id)
    .fetch_one(pool)
    .await
    .map_err(|e| format!("DB Error: {}", e))?;

    if let Some(init_id) = initiating_model_id {
        if init_id == verifier_model_id {
            return Err(
                "A model cannot verify its own work. Independent verifier required.".into(),
            );
        }
    }

    let response: ModelVerifierResponse =
        serde_json::from_str(&structured_payload).map_err(|_| {
            "Malformed verifier response. Must be valid JSON with decision, reason, and confidence."
                .to_string()
        })?;

    if response.decision != "PASS" && response.decision != "FAIL" {
        return Err("Malformed verifier response. 'decision' must be 'PASS' or 'FAIL'.".into());
    }

    let decision_str = if response.decision == "PASS" {
        "approve"
    } else {
        "reject"
    };

    let decision_id = uuid::Uuid::new_v4().to_string();
    let decided_at = chrono::Utc::now().to_rfc3339();

    sqlx::query(
        r#"
        INSERT INTO verification_decisions (id, run_id, verifier_type, verifier_id, decision, reason, decided_at)
        VALUES (?, ?, 'model', ?, ?, ?, ?)
        "#
    )
    .bind(&decision_id)
    .bind(&run_id)
    .bind(&verifier_model_id)
    .bind(&decision_str)
    .bind(&response.reason)
    .bind(&decided_at)
    .execute(pool)
    .await
    .map_err(|e| format!("DB Error: {}", e))?;

    let new_run_status = if decision_str == "approve" {
        "verified"
    } else {
        "rejected"
    };

    sqlx::query("UPDATE verification_runs SET run_status = ?, completed_at = ? WHERE id = ?")
        .bind(new_run_status)
        .bind(&decided_at)
        .bind(&run_id)
        .execute(pool)
        .await
        .map_err(|e| format!("DB Error: {}", e))?;

    Ok(())
}

#[tauri::command]
pub async fn mark_task_complete(
    state: tauri::State<'_, crate::AppState>,
    antigravity_state: tauri::State<'_, crate::antigravity_gate::AntigravityState>,
    app_handle: tauri::AppHandle,
    task_id: String,
    task_line_hash: String,
    session_id: Option<String>,
    initiating_model_id: Option<String>,
    compliance_block: String,
) -> Result<String, String> {
    // 1. GOVERNANCE GATE
    // M-011: Use TrierError (Critical) for all governance gate errors — consistent with execute_prompt/retry_prompt.
    let s_id = session_id.clone().ok_or_else(|| {
        crate::error::TrierError::new(
            "ANTIGRAVITY_MISSING_SESSION",
            crate::error::ErrorSeverity::Critical,
            "Governance Gate Blocked",
            "session_id is required for governance compliance",
        )
        .to_string_err()
    })?;

    // C-004: Use canonical workspace resolver — not app_data_dir() which points to the wrong location.
    let workspace_path = crate::antigravity_gate::resolve_workspace_path();

    #[derive(Clone, serde::Serialize)]
    struct TracePayload {
        timestamp: String,
        message: String,
    }
    let emit_trace = |msg: &str| {
        let _ = tauri::Emitter::emit(
            &app_handle,
            "stream:trace",
            TracePayload {
                timestamp: chrono::Utc::now().to_rfc3339(),
                message: msg.to_string(),
            },
        );
    };

    let governance_content_opt = crate::antigravity_gate::read_antigravity_file_or_restore(
        &workspace_path,
    )
    .map_err(|e| {
        crate::error::TrierError::new(
            "ANTIGRAVITY_READ_ERROR",
            crate::error::ErrorSeverity::Critical,
            "Governance Gate Blocked",
            &format!("Failed to read MoreAI Governance.md: {}", e),
        )
        .with_resource("MoreAI Governance.md")
        .with_fix("Ensure the file exists in the correct path and is readable.")
        .to_string_err()
    })?;

    // Hoisted so proof-metadata capture below can reference them regardless of bypass state
    let mut current_hash = String::new();
    let mut challenge_nonce = String::new();

    if let Some(ref content) = governance_content_opt {
        current_hash = crate::antigravity_gate::compute_antigravity_hash(content);

        let challenge = {
            let challenges = antigravity_state.challenges.lock().await;
            challenges.get(&s_id).cloned().ok_or_else(|| {
                crate::error::TrierError::new(
                    "ANTIGRAVITY_COMPLIANCE_FAILED",
                    crate::error::ErrorSeverity::Critical,
                    "Governance Proof Invalid",
                    "No active challenge found for session",
                )
                .to_string_err()
            })?
        };
        challenge_nonce = challenge.nonce.clone();

        if let Err(e) = crate::antigravity_gate::validate_compliance_response(
            &challenge,
            &compliance_block,
            &current_hash,
            60,
        ) {
            let err_msg = format!("Governance compliance validation failed: {}", e);
            emit_trace(&format!("antigravity:validation_failed:{}", e));
            return Err(crate::error::TrierError::new(
                "ANTIGRAVITY_COMPLIANCE_FAILED",
                crate::error::ErrorSeverity::Critical,
                "Governance Proof Invalid",
                &err_msg,
            )
            .to_string_err());
        }

        // Consume on success
        {
            let mut challenges = antigravity_state.challenges.lock().await;
            challenges.remove(&s_id);
        }
        emit_trace("antigravity:validation_passed");
    } else {
        emit_trace("antigravity:bypassed (empty governance file — user opted out)");
    }

    // Phase X-G: Capture proof metadata
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(compliance_block.as_bytes());
    let proof_hash = hasher
        .finalize()
        .iter()
        .map(|b| format!("{:02x}", b))
        .collect::<String>();

    emit_trace(&format!("antigravity:proof_hash:{}", proof_hash));

    // Update verification runs with proof metadata
    let now = chrono::Utc::now().to_rfc3339();
    let _ = sqlx::query(
        r#"
        UPDATE verification_runs
        SET antigravity_proof_hash = ?, antigravity_hash = ?, antigravity_nonce_id = ?, antigravity_validated_at = ?
        WHERE id = (
            SELECT r.id 
            FROM verification_runs r
            JOIN task_completion_attempts a ON a.id = r.attempt_id
            WHERE a.task_id = ? AND r.run_status = 'verified'
            ORDER BY r.completed_at DESC
            LIMIT 1
        )
        "#
    )
    .bind(&proof_hash)
    .bind(&current_hash)
    .bind(&challenge_nonce)
    .bind(&now)
    .bind(&task_id)
    .execute(&*state.pool)
    .await;

    mark_task_complete_inner(
        &*state.pool,
        task_id,
        task_line_hash,
        session_id,
        initiating_model_id,
    )
    .await
}

pub async fn mark_task_complete_inner(
    pool: &SqlitePool,
    task_id: String,
    task_line_hash: String,
    session_id: Option<String>,
    initiating_model_id: Option<String>,
) -> Result<String, String> {
    // 1. Call guard
    let guard_res = guard_task_completion_inner(
        pool,
        task_id.clone(),
        task_line_hash.clone(),
        session_id,
        initiating_model_id,
    )
    .await?;

    if !guard_res.allowed {
        return Err(format!("Task completion blocked: {}", guard_res.reason));
    }

    // 2. Read TASK_LIST.md — H-008: use canonical resolver, not current_dir().
    let task_list_path = crate::antigravity_gate::resolve_task_list_path();

    let content = tokio::fs::read_to_string(&task_list_path)
        .await
        .map_err(|e| e.to_string())?;

    // 3. Find the line
    let mut new_lines = Vec::new();
    let mut found = false;

    for line in content.lines() {
        use sha2::Digest;
        let mut line_hasher = sha2::Sha256::new();
        line_hasher.update(line.as_bytes());
        let current_line_hash = line_hasher
            .finalize()
            .iter()
            .map(|b| format!("{:02x}", b))
            .collect::<String>();

        if current_line_hash == task_line_hash {
            let new_line = line.replacen("[ ]", "[x]", 1);
            if new_line == line {
                let new_line_upper = line.replacen("[ ]", "[X]", 1);
                new_lines.push(new_line_upper);
            } else {
                new_lines.push(new_line);
            }
            found = true;
        } else {
            new_lines.push(line.to_string());
        }
    }

    if !found {
        return Err("Could not find the matching line in TASK_LIST.md to update.".to_string());
    }

    // 4. Create backup
    let backup_path = crate::antigravity_gate::resolve_workspace_path().join("TASK_LIST.md.bak");
    tokio::fs::write(&backup_path, &content)
        .await
        .map_err(|e| format!("Failed to create backup: {}", e))?;

    // 5. Write new content
    let new_content = new_lines.join("\n") + "\n";
    tokio::fs::write(&task_list_path, &new_content)
        .await
        .map_err(|e| format!("Failed to write TASK_LIST.md: {}", e))?;

    // 6. Audit entry is inherently managed by the guard_task_completion successfully executing and returning

    Ok(format!("Task {} successfully marked complete.", task_id))
}

#[cfg(test)]
mod tests {
    use super::*;

    // H-009: check_verifier_source_class unit tests

    #[test]
    fn test_online_api_permitted() {
        assert!(check_verifier_source_class("online_api").is_ok());
    }

    #[test]
    fn test_local_llm_permitted() {
        assert!(check_verifier_source_class("local_llm").is_ok());
    }

    #[test]
    fn test_local_api_permitted() {
        assert!(check_verifier_source_class("local_api").is_ok());
    }

    #[test]
    fn test_bridge_node_permitted() {
        assert!(check_verifier_source_class("bridge_node").is_ok());
    }

    #[test]
    fn test_test_adapter_rejected() {
        let result = check_verifier_source_class("test_adapter");
        assert_eq!(
            result.err().unwrap(),
            "test_adapter is not permitted to act as a verifier."
        );
    }

    #[test]
    fn test_p2p_friend_share_rejected() {
        let result = check_verifier_source_class("p2p_friend_share");
        assert_eq!(
            result.err().unwrap(),
            "p2p_friend_share is not permitted to act as a verifier."
        );
    }

    #[test]
    fn test_unknown_rejected() {
        let result = check_verifier_source_class("unknown");
        assert!(result.is_err());
        assert!(result
            .err()
            .unwrap()
            .contains("not in the permitted verifier set"));
    }

    #[test]
    fn test_arbitrary_class_rejected() {
        let result = check_verifier_source_class("some_future_class");
        assert!(result.is_err());
        assert!(result
            .err()
            .unwrap()
            .contains("not in the permitted verifier set"));
    }
}
