// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone)]
pub struct DecisionLedgerEntry {
    pub id: String,
    pub run_id: String,
    pub timestamp: String,
    pub narrative: String,
    pub phase_36_negotiated_autonomy_status: String,
    pub phase_37_audit_hash: String,
}

#[tauri::command]
pub fn get_decision_ledger(run_id: String) -> Vec<DecisionLedgerEntry> {
    // Scaffolded mock data
    vec![
        DecisionLedgerEntry {
            id: "dec-001".into(),
            run_id: run_id.clone(),
            timestamp: "2026-05-06T10:00:00Z".into(),
            narrative: "User requested a financial analysis. The system determined this was a high-stakes task requiring the Hybrid execution mode to protect sensitive data while leveraging cloud reasoning.".into(),
            phase_36_negotiated_autonomy_status: "Pre-approved by active policy".into(),
            phase_37_audit_hash: "a2b4c6d8e0f1a2b4c6d8e0f1a2b4c6d8e0f1a2b4c6d8e0f1a2b4c6d8e0f1a2b4".into(),
        },
        DecisionLedgerEntry {
            id: "dec-002".into(),
            run_id: run_id.clone(),
            timestamp: "2026-05-06T10:00:08Z".into(),
            narrative: "Model generated the draft. The SRP verification engine verified 4 out of 4 claims against the provided local PDF documents. Because the confidence score reached 88.5%, the system decided it was safe to proceed to finalization without human intervention.".into(),
            phase_36_negotiated_autonomy_status: "Autonomously executed (confidence > 80%)".into(),
            phase_37_audit_hash: "f1e0d8c6b4a2f1e0d8c6b4a2f1e0d8c6b4a2f1e0d8c6b4a2f1e0d8c6b4a2f1e0".into(),
        },
        DecisionLedgerEntry {
            id: "dec-003".into(),
            run_id: run_id.clone(),
            timestamp: "2026-05-06T10:00:12Z".into(),
            narrative: "The final artifact was saved locally. A cryptographic hash of the execution chain was generated and secured to the audit ledger to ensure non-repudiation.".into(),
            phase_36_negotiated_autonomy_status: "Complete".into(),
            phase_37_audit_hash: "9876543210fedcba9876543210fedcba9876543210fedcba9876543210fedcba".into(),
        },
    ]
}
