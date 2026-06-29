//! Redacted enterprise diagnostics for AV/EDR support incidents.
//!
//! This command intentionally exports status metadata only. It never reads or
//! serializes raw API keys, prompts, chat transcripts, local documents, or
//! private workspace contents.

use tauri::Manager;

#[tauri::command]
pub async fn export_enterprise_diagnostic_bundle(app: tauri::AppHandle) -> Result<String, String> {
    let diagnostics_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("App data dir error: {e}"))?
        .join("diagnostics");
    std::fs::create_dir_all(&diagnostics_dir)
        .map_err(|e| format!("Could not create diagnostics directory: {e}"))?;

    let generated_at = chrono::Utc::now().to_rfc3339();
    let file_stamp = generated_at
        .chars()
        .map(|ch| if ch.is_ascii_alphanumeric() { ch } else { '-' })
        .collect::<String>();
    let path = diagnostics_dir.join(format!("enterprise-diagnostic-{file_stamp}.json"));

    let key_store = crate::key_store::key_store_health();
    let database_health = crate::commands::db_health::get_database_health_report(app.clone())
        .await
        .ok();
    let runtime_dependencies =
        crate::commands::runtime_dependencies::list_runtime_dependency_status(app.clone())
            .await
            .ok();
    let bee_tts_ready = crate::commands::bee_tts::bee_tts_status().await;
    let key_store_status = key_store.status.clone();
    let key_store_degraded_reason = key_store.degraded_reason.clone();
    let database_status = database_health
        .as_ref()
        .map(|report| report.overall_status.clone())
        .unwrap_or_else(|| "unknown".to_string());
    let database_recommendation = database_health
        .as_ref()
        .and_then(|report| report.recommendations.first().cloned());
    let sidecar_status = if bee_tts_ready {
        "tts_ready"
    } else {
        "tts_not_ready"
    };
    let sidecar_failure = if bee_tts_ready {
        serde_json::Value::Null
    } else {
        serde_json::Value::String("Bee TTS sidecar did not report ready during export.".to_string())
    };

    let payload = serde_json::json!({
        "schema": "more-ai.enterprise-diagnostic.v1",
        "redaction": {
            "enforced": true,
            "excluded": [
                "raw_api_keys",
                "prompts_marked_private",
                "chat_transcripts",
                "local_document_contents",
                "environment_secrets"
            ]
        },
        "generatedAt": generated_at,
        "app": {
            "name": app.package_info().name.clone(),
            "version": app.package_info().version.to_string(),
        },
        "keyStore": key_store,
        "databaseHealth": database_health,
        "runtimeDependencies": runtime_dependencies,
        "structuredDiagnostics": [
            {
                "category": "key_store",
                "status": key_store_status,
                "whatFailed": key_store_degraded_reason,
                "whatStillWorks": "Local-only DugBee skills, local diagnostics, and non-key workflows can still work.",
                "nextStep": "Open Settings > Database Storage, review Database Health, and check AV/EDR actions against keys.db."
            },
            {
                "category": "database",
                "status": database_status,
                "whatFailed": database_recommendation,
                "whatStillWorks": "Unrelated local UI surfaces can continue unless their own database is degraded.",
                "nextStep": "Review WAL/SHM, live-recovery, readonly, and quick-check details in Database Health."
            },
            {
                "category": "network_policy",
                "status": "metadata_only",
                "whatFailed": "No live network probe is run during diagnostic export.",
                "whatStillWorks": "Local chat, local diagnostics, and local-only DugBee skills do not require external network.",
                "nextStep": "If users report 10013, DNS, TLS, or timeout failures, compare the failing domain to the AV/EDR allowlist guide."
            },
            {
                "category": "sidecars",
                "status": sidecar_status,
                "whatFailed": sidecar_failure,
                "whatStillWorks": "Text responses and unrelated sidecars can continue; DugBee speech stays silent until local Bee TTS is repaired.",
                "nextStep": "Review runtimeDependencies, Bee TTS diagnostics, Python runtime trust rules, and sidecar auth/token status."
            }
        ],
        "supportNotes": [
            "Use this bundle with the AV/EDR recovery runbooks.",
            "If keys.db is missing, quarantined, or replaced by an empty recovery DB, re-save provider keys after restoring trust rules.",
            "Network block symptoms include Windows socket error 10013, DNS filtering, TLS inspection failures, and repeated provider timeouts."
        ]
    });

    let json = serde_json::to_string_pretty(&payload)
        .map_err(|e| format!("Could not serialize diagnostics: {e}"))?;
    std::fs::write(&path, json).map_err(|e| format!("Could not write diagnostics: {e}"))?;
    Ok(path.to_string_lossy().into_owned())
}
