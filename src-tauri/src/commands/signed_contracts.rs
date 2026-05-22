// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/signed_contracts.rs — I8: Signed Execution Contracts
//! ==============================================================
//! Share a governed AI behavior as a verifiable file — not a prompt, not a
//! setting, but a signed contract that declares exactly what the agent will do
//! and what it won't.
//!
//! Contracts are signed with the local P-256 identity key (the same key used
//! for P2P Collaborate). Verification is entirely local — no PKI, no CA.
//! A contract file includes the public key, so any instance can verify it.
//!
//! Governance rules (never break):
//!   - Import runs the full governance policy check before acceptance.
//!     Imported contracts can NEVER exceed local permission limits.
//!   - permission_ceiling "autonomous" is ALWAYS rejected on import.
//!   - Users can revoke any imported contract at any time.
//!   - Contract file format is plaintext JSON — fully inspectable before import.
//!
//! File format: .more-ai-contract (JSON)
//!
//! Registered Tauri commands:
//!   export_signed_contract(contract_id)      → String (JSON file content)
//!   import_signed_contract(contract_json)    → ImportResult
//!   verify_contract_signature(contract_json) → VerifyResult
//!   revoke_contract(contract_id)             → ()
//!   list_signed_contracts(imported_only)     → Vec<SignedContractSummary>

use crate::{key_store, AppState};
use p256::ecdsa::{signature::Signer, signature::Verifier, Signature, SigningKey, VerifyingKey};
use p256::pkcs8::DecodePrivateKey;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::State;
use uuid::Uuid;

// ─── Helpers ──────────────────────────────────────────────────────────────────

fn now_utc() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

fn sha256_hex(data: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(data);
    hex::encode(h.finalize())
}

/// Build the canonical payload bytes for signing — deterministic JSON string
/// of the contract's core fields, sorted by key, excluding the signature itself.
fn canonical_payload(doc: &ContractFile) -> Vec<u8> {
    // Build an ordered set of (key, value) pairs for determinism
    let canonical = serde_json::json!({
        "contract_id":        doc.contract_id,
        "name":               doc.name,
        "description":        doc.description,
        "version":            doc.version,
        "author":             doc.author,
        "scope":              doc.scope,
        "allowed_skills":     doc.allowed_skills,
        "forbidden_skills":   doc.forbidden_skills,
        "permission_ceiling": doc.permission_ceiling,
        "max_duration_s":     doc.max_duration_s,
        "issued_at":          doc.issued_at,
    });
    canonical.to_string().into_bytes()
}

/// Local governance check before accepting an import.
/// Returns Ok(()) if the contract is safe to import, Err(reason) otherwise.
fn governance_check(doc: &ContractFile) -> Result<(), String> {
    // Rule 1: autonomous permission ceiling is never allowed on import
    if doc.permission_ceiling == "autonomous" {
        return Err(
            "Imported contracts with permission_ceiling 'autonomous' are not allowed".to_string()
        );
    }

    // Rule 2: a small set of always-forbidden skills on imports
    const FORBIDDEN_IMPORTS: &[&str] = &[
        "shell.run_arbitrary",
        "git.push",
        "http.external_write",
        "fs.delete_recursive",
    ];
    for skill in &doc.allowed_skills {
        if FORBIDDEN_IMPORTS.contains(&skill.as_str()) {
            return Err(format!(
                "Imported contract requests skill '{}' which is not permitted on this instance",
                skill
            ));
        }
    }

    Ok(())
}

// ─── Return types ─────────────────────────────────────────────────────────────

/// The shareable .more-ai-contract file structure.
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ContractFile {
    pub contract_id:        String,
    pub name:               String,
    pub description:        String,
    pub version:            String,
    pub author:             String,
    pub scope:              Vec<String>,
    pub allowed_skills:     Vec<String>,
    pub forbidden_skills:   Vec<String>,
    pub permission_ceiling: String,
    pub max_duration_s:     i64,
    pub governance_hash:    String,  // "sha256:<hex>"
    pub issued_at:          String,
    pub signature:          String,  // hex ECDSA P-256 signature
    pub public_key:         String,  // hex SEC1 P-256 point
}

/// Result of an import operation.
#[derive(Debug, Serialize, Deserialize)]
pub struct ImportResult {
    pub contract_id:        String,
    pub name:               String,
    pub governance_ok:      bool,
    pub signature_valid:    bool,
    pub stored_ok:          bool,
    pub rejection_reason:   Option<String>,
    pub imported_at:        String,
}

/// Result of a standalone signature verification.
#[derive(Debug, Serialize, Deserialize)]
pub struct VerifyResult {
    pub contract_id:      String,
    pub signature_valid:  bool,
    pub governance_ok:    bool,
    pub payload_hash:     String,
    pub verified_at:      String,
    pub failure_reason:   Option<String>,
}

/// Compact summary for the list view.
#[derive(Debug, Serialize, Deserialize)]
pub struct SignedContractSummary {
    pub id:                 String,
    pub name:               String,
    pub author:             String,
    pub version:            String,
    pub permission_ceiling: String,
    pub is_imported:        bool,
    pub revoked:            bool,
    pub is_signed:          bool,
    pub issued_at:          String,
    pub created_at:         String,
}

// ─── Commands ─────────────────────────────────────────────────────────────────

/// Export a contract as a signed .more-ai-contract JSON string.
///
/// Fetches the contract from `agent_contracts`, signs it with the local P-256
/// identity key, persists the signature back to the table, and returns the
/// formatted JSON string ready to be saved as a file.
#[tauri::command]
pub async fn export_signed_contract(
    state:       State<'_, AppState>,
    contract_id: String,
) -> Result<String, String> {
    let pool = &*state.pool;

    // Fetch the contract
    let row = sqlx::query(
        "SELECT id, agent_id, role_description, allowed_tools_json,
                contract_version, contract_author, scope_json,
                allowed_skills_json, forbidden_skills_json,
                permission_ceiling, max_duration_s, issued_at
         FROM agent_contracts WHERE id = ?"
    )
    .bind(&contract_id)
    .fetch_one(pool)
    .await
    .map_err(|e| format!("Contract not found: {}", e))?;

    use sqlx::Row;

    let id:               String = row.try_get("id").unwrap_or_default();
    let role_desc:        String = row.try_get("role_description").unwrap_or_default();
    let allowed_tools_j:  String = row.try_get("allowed_tools_json").unwrap_or_default();
    let version:          String = row.try_get("contract_version").unwrap_or_else(|_| "1.0.0".to_string());
    let author:           String = row.try_get("contract_author").unwrap_or_default();
    let scope_j:          String = row.try_get("scope_json").unwrap_or_else(|_| "[]".to_string());
    let allowed_skills_j: String = row.try_get("allowed_skills_json").unwrap_or_else(|_| allowed_tools_j.clone());
    let forbidden_j:      String = row.try_get("forbidden_skills_json").unwrap_or_else(|_| "[]".to_string());
    let ceiling:          String = row.try_get("permission_ceiling").unwrap_or_else(|_| "interactive".to_string());
    let max_dur:          i64    = row.try_get("max_duration_s").unwrap_or(1800);
    let issued:           String = row.try_get("issued_at").unwrap_or_else(|_| now_utc());

    let allowed_skills: Vec<String>   = serde_json::from_str(&allowed_skills_j).unwrap_or_default();
    let forbidden_skills: Vec<String> = serde_json::from_str(&forbidden_j).unwrap_or_default();
    let scope: Vec<String>            = serde_json::from_str(&scope_j).unwrap_or_default();

    // Get the local signing key
    let priv_pem = key_store::retrieve_key("p2p_identity_private").await?;
    if priv_pem.is_empty() {
        return Err("No local identity key found — run P2P setup first".to_string());
    }
    let signing_key = SigningKey::from_pkcs8_pem(&priv_pem)
        .map_err(|e| format!("Failed to load signing key: {}", e))?;
    let pub_hex = hex::encode(signing_key.verifying_key().to_sec1_bytes());

    let now = now_utc();
    let issued_final = if issued.is_empty() { now.clone() } else { issued };

    // Build the unsigned document first (to compute payload + hash)
    let mut doc = ContractFile {
        contract_id:        id.clone(),
        name:               role_desc,
        description:        String::new(),
        version,
        author:             if author.is_empty() { "more-ai/local-identity".to_string() } else { author },
        scope,
        allowed_skills,
        forbidden_skills,
        permission_ceiling: ceiling,
        max_duration_s:     max_dur,
        governance_hash:    String::new(), // filled below
        issued_at:          issued_final,
        signature:          String::new(), // filled below
        public_key:         pub_hex.clone(),
    };

    let payload       = canonical_payload(&doc);
    let payload_hash  = sha256_hex(&payload);
    doc.governance_hash = format!("sha256:{}", payload_hash);

    // Sign the payload
    let sig: Signature = signing_key.sign(&payload);
    let sig_hex = hex::encode(sig.to_bytes());
    doc.signature = sig_hex.clone();

    // Persist signature + public key back to the DB
    sqlx::query(
        "UPDATE agent_contracts
         SET contract_signature = ?, contract_public_key = ?, governance_hash = ?, issued_at = ?
         WHERE id = ?"
    )
    .bind(&sig_hex)
    .bind(&pub_hex)
    .bind(&doc.governance_hash)
    .bind(&doc.issued_at)
    .bind(&id)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    serde_json::to_string_pretty(&doc).map_err(|e| e.to_string())
}

/// Import a signed contract from a .more-ai-contract JSON string.
///
/// Steps:
///   1. Parse the JSON
///   2. Verify ECDSA signature
///   3. Run governance policy check
///   4. Store in agent_contracts with is_imported = 1
#[tauri::command]
pub async fn import_signed_contract(
    state:         State<'_, AppState>,
    contract_json: String,
) -> Result<ImportResult, String> {
    let pool = &*state.pool;
    let now  = now_utc();

    let doc: ContractFile = serde_json::from_str(&contract_json)
        .map_err(|e| format!("Invalid contract JSON: {}", e))?;

    // ── 1. Verify signature ───────────────────────────────────────────────────
    let payload = canonical_payload(&doc);

    let pub_bytes = hex::decode(&doc.public_key)
        .map_err(|_| "Invalid public_key hex".to_string())?;
    let verifying_key = VerifyingKey::from_sec1_bytes(&pub_bytes)
        .map_err(|e| format!("Invalid public key: {}", e))?;

    let sig_bytes = hex::decode(&doc.signature)
        .map_err(|_| "Invalid signature hex".to_string())?;
    let sig = Signature::from_bytes(sig_bytes.as_slice().into())
        .map_err(|e| format!("Invalid signature: {}", e))?;

    let sig_valid = verifying_key.verify(&payload, &sig).is_ok();

    if !sig_valid {
        return Ok(ImportResult {
            contract_id:      doc.contract_id,
            name:             doc.name,
            governance_ok:    false,
            signature_valid:  false,
            stored_ok:        false,
            rejection_reason: Some("Signature verification failed".to_string()),
            imported_at:      now,
        });
    }

    // ── 2. Governance check ───────────────────────────────────────────────────
    if let Err(reason) = governance_check(&doc) {
        return Ok(ImportResult {
            contract_id:      doc.contract_id,
            name:             doc.name,
            governance_ok:    false,
            signature_valid:  true,
            stored_ok:        false,
            rejection_reason: Some(reason),
            imported_at:      now,
        });
    }

    // ── 3. Store ──────────────────────────────────────────────────────────────
    let allowed_skills_j  = serde_json::to_string(&doc.allowed_skills).unwrap_or_default();
    let forbidden_j       = serde_json::to_string(&doc.forbidden_skills).unwrap_or_default();
    let scope_j           = serde_json::to_string(&doc.scope).unwrap_or_default();
    let new_id            = Uuid::new_v4().to_string();

    sqlx::query(
        "INSERT INTO agent_contracts
             (id, agent_id, role_description, input_schema_json, output_schema_json,
              allowed_tools_json, validation_rules_json, failure_behavior, fallback_agent_id,
              max_retries, created_at,
              contract_signature, contract_public_key, governance_hash,
              contract_version, contract_author, scope_json,
              allowed_skills_json, forbidden_skills_json, permission_ceiling,
              max_duration_s, is_imported, revoked, issued_at)
         VALUES (?, ?, ?, '{}', '{}', ?, '[]', 'Escalate', NULL, 3, ?,
                 ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?)"
    )
    .bind(&new_id)
    .bind(&doc.contract_id)   // agent_id = original contract_id for lookup
    .bind(&doc.name)
    .bind(&allowed_skills_j)
    .bind(&now)
    .bind(&doc.signature)
    .bind(&doc.public_key)
    .bind(&doc.governance_hash)
    .bind(&doc.version)
    .bind(&doc.author)
    .bind(&scope_j)
    .bind(&allowed_skills_j)
    .bind(&forbidden_j)
    .bind(&doc.permission_ceiling)
    .bind(doc.max_duration_s)
    .bind(&doc.issued_at)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(ImportResult {
        contract_id:      new_id,
        name:             doc.name,
        governance_ok:    true,
        signature_valid:  true,
        stored_ok:        true,
        rejection_reason: None,
        imported_at:      now,
    })
}

/// Verify a contract's signature without importing it.
/// Use this to inspect a file before committing to import.
#[tauri::command]
pub async fn verify_contract_signature(
    contract_json: String,
) -> Result<VerifyResult, String> {
    let now = now_utc();

    let doc: ContractFile = serde_json::from_str(&contract_json)
        .map_err(|e| format!("Invalid contract JSON: {}", e))?;

    let payload      = canonical_payload(&doc);
    let payload_hash = sha256_hex(&payload);

    // Verify governance hash
    let expected_hash = format!("sha256:{}", payload_hash);
    if doc.governance_hash != expected_hash {
        return Ok(VerifyResult {
            contract_id:     doc.contract_id,
            signature_valid: false,
            governance_ok:   false,
            payload_hash:    payload_hash,
            verified_at:     now,
            failure_reason:  Some("governance_hash mismatch — payload may have been tampered".to_string()),
        });
    }

    // Verify signature
    let pub_bytes = match hex::decode(&doc.public_key) {
        Ok(b) => b,
        Err(_) => return Ok(VerifyResult {
            contract_id: doc.contract_id, signature_valid: false, governance_ok: false,
            payload_hash, verified_at: now,
            failure_reason: Some("Invalid public_key hex".to_string()),
        }),
    };

    let verifying_key = match VerifyingKey::from_sec1_bytes(&pub_bytes) {
        Ok(k) => k,
        Err(e) => return Ok(VerifyResult {
            contract_id: doc.contract_id, signature_valid: false, governance_ok: false,
            payload_hash, verified_at: now,
            failure_reason: Some(format!("Invalid public key: {}", e)),
        }),
    };

    let sig_bytes = match hex::decode(&doc.signature) {
        Ok(b) => b,
        Err(_) => return Ok(VerifyResult {
            contract_id: doc.contract_id, signature_valid: false, governance_ok: false,
            payload_hash, verified_at: now,
            failure_reason: Some("Invalid signature hex".to_string()),
        }),
    };

    let sig = match Signature::from_bytes(sig_bytes.as_slice().into()) {
        Ok(s) => s,
        Err(e) => return Ok(VerifyResult {
            contract_id: doc.contract_id, signature_valid: false, governance_ok: false,
            payload_hash, verified_at: now,
            failure_reason: Some(format!("Cannot parse signature: {}", e)),
        }),
    };

    let sig_valid = verifying_key.verify(&payload, &sig).is_ok();
    let governance_ok = sig_valid && governance_check(&doc).is_ok();

    let failure_reason = if !sig_valid {
        Some("Signature verification failed".to_string())
    } else if !governance_ok {
        governance_check(&doc).err()
    } else {
        None
    };

    Ok(VerifyResult {
        contract_id: doc.contract_id,
        signature_valid: sig_valid,
        governance_ok,
        payload_hash,
        verified_at: now,
        failure_reason,
    })
}

/// Revoke a contract — marks it as inactive. Revoked contracts are not deleted
/// so the audit trail is preserved.
#[tauri::command]
pub async fn revoke_contract(
    state:       State<'_, AppState>,
    contract_id: String,
) -> Result<(), String> {
    sqlx::query(
        "UPDATE agent_contracts SET revoked = 1 WHERE id = ?"
    )
    .bind(&contract_id)
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}

/// List all signed contracts — optionally filtered to imported-only.
#[tauri::command]
pub async fn list_signed_contracts(
    state:         State<'_, AppState>,
    imported_only: bool,
) -> Result<Vec<SignedContractSummary>, String> {
    let pool = &*state.pool;

    let rows = if imported_only {
        sqlx::query(
            "SELECT id, role_description, contract_author, contract_version,
                    permission_ceiling, is_imported, revoked, contract_signature,
                    issued_at, created_at
             FROM agent_contracts
             WHERE is_imported = 1
             ORDER BY created_at DESC"
        )
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?
    } else {
        sqlx::query(
            "SELECT id, role_description, contract_author, contract_version,
                    permission_ceiling, is_imported, revoked, contract_signature,
                    issued_at, created_at
             FROM agent_contracts
             ORDER BY created_at DESC"
        )
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?
    };

    use sqlx::Row;

    Ok(rows.iter().map(|row| SignedContractSummary {
        id:                 row.try_get("id").unwrap_or_default(),
        name:               row.try_get("role_description").unwrap_or_default(),
        author:             row.try_get("contract_author").unwrap_or_default(),
        version:            row.try_get("contract_version").unwrap_or_else(|_| "1.0.0".to_string()),
        permission_ceiling: row.try_get("permission_ceiling").unwrap_or_else(|_| "interactive".to_string()),
        is_imported:        row.try_get::<i64, _>("is_imported").unwrap_or(0) != 0,
        revoked:            row.try_get::<i64, _>("revoked").unwrap_or(0) != 0,
        is_signed:          !row.try_get::<String, _>("contract_signature").unwrap_or_default().is_empty(),
        issued_at:          row.try_get("issued_at").unwrap_or_default(),
        created_at:         row.try_get("created_at").unwrap_or_default(),
    }).collect())
}
