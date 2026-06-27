// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! doc_creator.rs — Doc / Schematic Creator backend
//! ==================================================
//! Profile CRUD with PIN-based authentication (Argon2id hash).
//! Profile personal data is AES-256-GCM encrypted at rest.
//! Document and version CRUD for the live editor.

use argon2::{password_hash::SaltString, Argon2, PasswordHash, PasswordHasher, PasswordVerifier};
use rand::rngs::OsRng;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use tauri::State;
use uuid::Uuid;

use crate::AppState;

// ── Types ─────────────────────────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone)]
pub struct ProfileTile {
    pub id: String,
    pub display_name: String,
    pub initials: String,
    pub avatar_color: String,
    pub avatar_path: Option<String>,
    pub is_locked: bool,
    pub completeness_score: i64,
    pub created_at: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct ProfileData {
    pub first_name: String,
    pub last_name: String,
    pub title: String,
    pub company: String,
    pub phone: String,
    pub email: String,
    pub address: String,
    pub city: String,
    pub state: String,
    pub zip: String,
    pub country: String,
    pub department: String,
    pub website: String,
    pub linkedin: String,
    pub bio: String,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct DocSummary {
    pub id: String,
    pub profile_id: String,
    pub doc_type: String,
    pub title: String,
    pub version: i64,
    pub updated_at: String,
}

// ── Encryption helpers (AES-256-GCM with machine-unique key from keys.db) ────────
// CAT-5-001 FIX: Key is generated once per machine, stored in keys.db under
// "doc_creator_master_key", and cached in MASTER_KEY after first load.
// This means an exfiltrated DB cannot be decrypted without the machine's keys.db.

static MASTER_KEY: std::sync::OnceLock<[u8; 32]> = std::sync::OnceLock::new();

/// Get (or generate) the machine-unique AES-256-GCM master key.
/// On first call: reads from keys.db; generates and stores if absent.
/// Subsequent calls: returns cached value instantly.
async fn get_master_key() -> Result<[u8; 32], String> {
    if let Some(k) = MASTER_KEY.get() {
        return Ok(*k);
    }

    let existing = crate::key_store::retrieve_key("doc_creator_master_key")
        .await
        .unwrap_or_default();
    let key: [u8; 32] = if existing.is_empty() {
        // First run — generate a new random 32-byte key and persist it
        use rand::RngCore;
        let mut k = [0u8; 32];
        OsRng.fill_bytes(&mut k);
        let hex_key = hex::encode(k);
        crate::key_store::store_key("doc_creator_master_key", &hex_key)
            .await
            .map_err(|e| format!("Cannot store master key: {e}"))?;
        k
    } else {
        // Load existing key
        let bytes = hex::decode(&existing).map_err(|e| format!("Master key corrupt: {e}"))?;
        if bytes.len() != 32 {
            return Err("Master key wrong length — regenerate needed".into());
        }
        let mut k = [0u8; 32];
        k.copy_from_slice(&bytes);
        k
    };

    let _ = MASTER_KEY.set(key);
    Ok(key)
}

async fn encrypt_bytes_async(data: &[u8]) -> Result<Vec<u8>, String> {
    use aes_gcm::{aead::Aead, Aes256Gcm, Key, KeyInit, Nonce};
    let raw_key = get_master_key().await?;
    let key = Key::<Aes256Gcm>::from_slice(&raw_key);
    let cipher = Aes256Gcm::new(key);
    let nonce_bytes: [u8; 12] = rand_bytes_12();
    let nonce = Nonce::from_slice(&nonce_bytes);
    let mut ciphertext = cipher
        .encrypt(nonce, data)
        .map_err(|e| format!("Encrypt error: {e}"))?;
    let mut result = nonce_bytes.to_vec();
    result.append(&mut ciphertext);
    Ok(result)
}

async fn decrypt_bytes_async(blob: &[u8]) -> Result<Vec<u8>, String> {
    use aes_gcm::{aead::Aead, Aes256Gcm, Key, KeyInit, Nonce};
    if blob.len() < 12 {
        return Err("Invalid encrypted blob".into());
    }
    let raw_key = get_master_key().await?;
    // Try new machine-unique key first
    let key = Key::<Aes256Gcm>::from_slice(&raw_key);
    let cipher = Aes256Gcm::new(key);
    let nonce = Nonce::from_slice(&blob[..12]);
    if let Ok(plain) = cipher.decrypt(nonce, &blob[12..]) {
        return Ok(plain);
    }
    // Migration path: try legacy hardcoded key for data encrypted before this fix
    let legacy_key = legacy_key();
    let lkey = Key::<Aes256Gcm>::from_slice(&legacy_key);
    let lcipher = Aes256Gcm::new(lkey);
    lcipher
        .decrypt(nonce, &blob[12..])
        .map_err(|_| "Decryption failed — blob may be corrupt or from a different machine".into())
}

/// Legacy hardcoded key — only used as fallback migration path for existing data.
/// DO NOT use for new encryption. Remove this after all users have been migrated.
fn legacy_key() -> [u8; 32] {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    h.update(b"more-ai-trier-os-doc-creator-v1");
    h.finalize().into()
}

fn rand_bytes_12() -> [u8; 12] {
    use rand::RngCore;
    let mut buf = [0u8; 12];
    OsRng.fill_bytes(&mut buf);
    buf
}

// ── PIN hashing ───────────────────────────────────────────────────────────────

fn hash_pin(pin: &str) -> Result<String, String> {
    let salt = SaltString::generate(&mut OsRng);
    let argon2 = Argon2::default();
    argon2
        .hash_password(pin.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|e| format!("Hash error: {e}"))
}

fn verify_pin(pin: &str, hash: &str) -> bool {
    let Ok(parsed) = PasswordHash::new(hash) else {
        return false;
    };
    Argon2::default()
        .verify_password(pin.as_bytes(), &parsed)
        .is_ok()
}

/// Compute profile completeness score (0-100) from profile JSON fields (DCE-1-1).
fn compute_completeness(data: &serde_json::Value, has_signature: bool) -> i64 {
    let mut score: i64 = 0;
    let check = |field: &str| -> bool {
        data[field]
            .as_str()
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false)
    };
    // Core (40%)
    if check("first_name") {
        score += 5;
    }
    if check("last_name") {
        score += 5;
    }
    if check("email") {
        score += 10;
    }
    if check("phone") {
        score += 5;
    }
    if check("company") {
        score += 5;
    }
    if check("address") {
        score += 5;
    }
    if check("city") {
        score += 5;
    }
    // Professional (30%)
    if check("title") {
        score += 10;
    }
    if check("website") {
        score += 5;
    }
    if check("linkedin") {
        score += 5;
    }
    let bio = data["bio"].as_str().unwrap_or("");
    if bio.trim().len() > 50 {
        score += 10;
    }
    // Assets (20%)
    if has_signature {
        score += 20;
    }
    score.min(100)
}

fn make_initials(first: &str, last: &str) -> String {
    let f = first
        .chars()
        .next()
        .unwrap_or(' ')
        .to_uppercase()
        .next()
        .unwrap_or(' ');
    let l = last
        .chars()
        .next()
        .unwrap_or(' ')
        .to_uppercase()
        .next()
        .unwrap_or(' ');
    format!("{f}{l}")
}

/// Called at startup to pre-load the master key into the OnceLock cache.
pub async fn ensure_master_key() -> Result<(), String> {
    get_master_key().await.map(|_| ())
}

// ── Profile commands ──────────────────────────────────────────────────────────

/// List all profiles as tiles (no decrypted data, safe to show before PIN).
#[tauri::command]
pub async fn list_doc_profiles(state: State<'_, AppState>) -> Result<Vec<ProfileTile>, String> {
    let now = chrono::Utc::now();
    let rows = sqlx::query(
        "SELECT id, display_name, initials, avatar_color, avatar_path,
                failed_attempts, locked_until, completeness_score, created_at
         FROM doc_profiles ORDER BY created_at",
    )
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .iter()
        .map(|r| {
            let locked_until: Option<String> = r.try_get("locked_until").ok().flatten();
            let is_locked = locked_until
                .as_deref()
                .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
                .map(|dt| dt.with_timezone(&chrono::Utc) > now)
                .unwrap_or(false);
            ProfileTile {
                id: r.get("id"),
                display_name: r.get("display_name"),
                initials: r.get("initials"),
                avatar_color: r.get("avatar_color"),
                avatar_path: r.try_get("avatar_path").ok().flatten(),
                is_locked,
                completeness_score: r.try_get::<i64, _>("completeness_score").unwrap_or(0),
                created_at: r.get("created_at"),
            }
        })
        .collect())
}

/// Create a new profile. Returns the new profile ID.
#[tauri::command]
pub async fn create_doc_profile(
    state: State<'_, AppState>,
    profile_data: serde_json::Value,
    pin: String,
    avatar_color: String,
    avatar_path: Option<String>,
) -> Result<String, String> {
    if pin.len() != 6 || !pin.chars().all(|c| c.is_ascii_digit()) {
        return Err("PIN must be exactly 6 digits.".into());
    }

    let first = profile_data["first_name"]
        .as_str()
        .unwrap_or("")
        .trim()
        .to_string();
    let last = profile_data["last_name"]
        .as_str()
        .unwrap_or("")
        .trim()
        .to_string();
    if first.is_empty() && last.is_empty() {
        return Err("First or last name is required.".into());
    }

    let display_name = format!("{} {}", first, last).trim().to_string();
    let initials = make_initials(&first, &last);
    let pin_hash = hash_pin(&pin)?;
    let id = Uuid::new_v4().to_string();

    let data_bytes = serde_json::to_vec(&profile_data).map_err(|e| e.to_string())?;
    let enc_blob = encrypt_bytes_async(&data_bytes).await?;

    sqlx::query(
        "INSERT INTO doc_profiles (id, display_name, initials, avatar_color, avatar_path, pin_hash, profile_json_enc, completeness_score)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    )
    .bind(&id).bind(&display_name).bind(&initials)
    .bind(&avatar_color).bind(&avatar_path).bind(&pin_hash)
    .bind(&enc_blob)
    .bind(compute_completeness(&profile_data, false))
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(id)
}

/// Verify PIN and return decrypted profile data. Enforces lockout on failures.
#[tauri::command]
pub async fn unlock_doc_profile(
    state: State<'_, AppState>,
    profile_id: String,
    pin: String,
) -> Result<serde_json::Value, String> {
    let row = sqlx::query(
        "SELECT pin_hash, failed_attempts, locked_until, profile_json_enc
         FROM doc_profiles WHERE id = ?",
    )
    .bind(&profile_id)
    .fetch_one(&*state.pool)
    .await
    .map_err(|_| "Profile not found.".to_string())?;

    // Check lockout
    let locked_until: Option<String> = row.try_get("locked_until").ok().flatten();
    if let Some(lu) = &locked_until {
        if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(lu) {
            if dt.with_timezone(&chrono::Utc) > chrono::Utc::now() {
                let secs = (dt.with_timezone(&chrono::Utc) - chrono::Utc::now()).num_seconds();
                return Err(format!("Profile locked. Try again in {secs} seconds."));
            }
        }
    }

    let pin_hash: String = row.get("pin_hash");
    let failed: i64 = row.get("failed_attempts");

    if !verify_pin(&pin, &pin_hash) {
        let new_failed = failed + 1;
        let lockout_msg = if new_failed >= 3 {
            let until = (chrono::Utc::now() + chrono::Duration::seconds(30)).to_rfc3339();
            sqlx::query(
                "UPDATE doc_profiles SET failed_attempts = ?, locked_until = ? WHERE id = ?",
            )
            .bind(new_failed)
            .bind(&until)
            .bind(&profile_id)
            .execute(&*state.pool)
            .await
            .ok();
            format!(" Profile locked for 30 seconds after {new_failed} failed attempts.")
        } else {
            sqlx::query("UPDATE doc_profiles SET failed_attempts = ? WHERE id = ?")
                .bind(new_failed)
                .bind(&profile_id)
                .execute(&*state.pool)
                .await
                .ok();
            String::new()
        };
        return Err(format!("Incorrect PIN.{lockout_msg}"));
    }

    // Reset on success
    sqlx::query("UPDATE doc_profiles SET failed_attempts = 0, locked_until = NULL WHERE id = ?")
        .bind(&profile_id)
        .execute(&*state.pool)
        .await
        .ok();

    // Decrypt and return profile data
    let enc_blob: Vec<u8> = row.get("profile_json_enc");
    let plain = decrypt_bytes_async(&enc_blob).await?;
    let mut data: serde_json::Value =
        serde_json::from_slice(&plain).map_err(|e| format!("Profile data corrupt: {e}"))?;

    // Inject has_signature flag so frontend can compute profile completeness (DCE-1-1)
    let has_sig: bool = row
        .try_get::<Option<Vec<u8>>, _>("signature_blob_enc")
        .ok()
        .flatten()
        .map(|v| !v.is_empty())
        .unwrap_or(false);
    data["has_signature"] = serde_json::Value::Bool(has_sig);

    Ok(data)
}

/// Update profile data (PIN required for confirmation).
#[tauri::command]
pub async fn update_doc_profile(
    state: State<'_, AppState>,
    profile_id: String,
    pin: String,
    profile_data: serde_json::Value,
    avatar_color: Option<String>,
    avatar_path: Option<String>,
) -> Result<(), String> {
    // Verify PIN first
    let _ = unlock_doc_profile(state.clone(), profile_id.clone(), pin).await?;

    let first = profile_data["first_name"]
        .as_str()
        .unwrap_or("")
        .trim()
        .to_string();
    let last = profile_data["last_name"]
        .as_str()
        .unwrap_or("")
        .trim()
        .to_string();
    let display_name = format!("{} {}", first, last).trim().to_string();
    let initials = make_initials(&first, &last);

    let data_bytes = serde_json::to_vec(&profile_data).map_err(|e| e.to_string())?;
    let enc_blob = encrypt_bytes_async(&data_bytes).await?;

    let new_score = compute_completeness(&profile_data, false);
    sqlx::query(
        "UPDATE doc_profiles
         SET display_name = ?, initials = ?, avatar_color = COALESCE(?, avatar_color),
             avatar_path = COALESCE(?, avatar_path), profile_json_enc = ?,
             completeness_score = ?,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ?",
    )
    .bind(&display_name)
    .bind(&initials)
    .bind(&avatar_color)
    .bind(&avatar_path)
    .bind(&enc_blob)
    .bind(new_score)
    .bind(&profile_id)
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}

/// Save digital signature blob (PNG bytes) encrypted for this profile.
#[tauri::command]
pub async fn save_doc_signature(
    state: State<'_, AppState>,
    profile_id: String,
    pin: String,
    signature_png_base64: String,
) -> Result<(), String> {
    let _ = unlock_doc_profile(state.clone(), profile_id.clone(), pin).await?;

    let png_bytes = base64_decode(&signature_png_base64)?;
    let enc_blob = encrypt_bytes_async(&png_bytes).await?;

    sqlx::query(
        "UPDATE doc_profiles SET signature_blob_enc = ?,
         completeness_score = MIN(100, completeness_score + 20),
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?",
    )
    .bind(&enc_blob)
    .bind(&profile_id)
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}

/// Retrieve signature as base64 PNG (PIN required).
#[tauri::command]
pub async fn get_doc_signature(
    state: State<'_, AppState>,
    profile_id: String,
    pin: String,
) -> Result<Option<String>, String> {
    let _ = unlock_doc_profile(state.clone(), profile_id.clone(), pin).await?;

    let row = sqlx::query("SELECT signature_blob_enc FROM doc_profiles WHERE id = ?")
        .bind(&profile_id)
        .fetch_one(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;

    let enc: Option<Vec<u8>> = row.try_get("signature_blob_enc").ok().flatten();
    match enc {
        None => Ok(None),
        Some(blob) => {
            let plain = decrypt_bytes_async(&blob).await?;
            Ok(Some(base64_encode(&plain)))
        }
    }
}

/// Delete profile (PIN required).
#[tauri::command]
pub async fn delete_doc_profile(
    state: State<'_, AppState>,
    profile_id: String,
    pin: String,
) -> Result<(), String> {
    let _ = unlock_doc_profile(state.clone(), profile_id.clone(), pin).await?;

    sqlx::query("DELETE FROM doc_profiles WHERE id = ?")
        .bind(&profile_id)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;

    Ok(())
}

// ── Document Playbooks commands (DCE-7) ──────────────────────────────────────

#[derive(serde::Serialize, serde::Deserialize, Clone)]
pub struct Playbook {
    pub id: String,
    pub profile_id: String,
    pub name: String,
    pub doc_type: String,
    pub style_json: String,
    pub section_structure_json: String,
    pub source_paths_json: String,
    pub created_at: String,
}

/// Save a doc creator playbook (DCE-7-1/2).
#[tauri::command]
pub async fn save_doc_playbook(
    state: State<'_, AppState>,
    profile_id: String,
    name: String,
    doc_type: String,
    style_json: String,
    section_structure_json: String,
    source_paths_json: String,
) -> Result<String, String> {
    let id = uuid::Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO doc_playbooks (id, profile_id, name, doc_type, style_json, section_structure_json, source_paths_json)
         VALUES (?, ?, ?, ?, ?, ?, ?)"
    )
    .bind(&id).bind(&profile_id).bind(&name).bind(&doc_type)
    .bind(&style_json).bind(&section_structure_json).bind(&source_paths_json)
    .execute(&*state.pool).await.map_err(|e| e.to_string())?;
    Ok(id)
}

/// List doc creator playbooks for a profile (DCE-7-3).
#[tauri::command]
pub async fn list_doc_playbooks(
    state: State<'_, AppState>,
    profile_id: String,
) -> Result<Vec<Playbook>, String> {
    let rows = sqlx::query(
        "SELECT id, profile_id, name, doc_type, style_json, section_structure_json, source_paths_json, created_at
         FROM doc_playbooks WHERE profile_id = ? ORDER BY created_at DESC"
    )
    .bind(&profile_id).fetch_all(&*state.pool).await.map_err(|e| e.to_string())?;

    Ok(rows
        .iter()
        .map(|r| Playbook {
            id: r.get("id"),
            profile_id: r.get("profile_id"),
            name: r.get("name"),
            doc_type: r.get("doc_type"),
            style_json: r.get("style_json"),
            section_structure_json: r.get("section_structure_json"),
            source_paths_json: r.get("source_paths_json"),
            created_at: r.get("created_at"),
        })
        .collect())
}

/// Delete a doc creator playbook (DCE-7-4).
#[tauri::command]
pub async fn delete_doc_playbook(
    state: State<'_, AppState>,
    playbook_id: String,
) -> Result<(), String> {
    sqlx::query("DELETE FROM doc_playbooks WHERE id = ?")
        .bind(&playbook_id)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

// ── Per-type Knowledge Sources commands (DCE-5) ──────────────────────────────

/// Get the source map for all document types (DCE-5-1/2).
/// Returns: { "Resume / CV": ["path1", "url2"], ... }
#[tauri::command]
pub async fn get_type_sources(
    state: State<'_, AppState>,
    profile_id: String,
    pin: String,
) -> Result<serde_json::Value, String> {
    let _ = unlock_doc_profile(state.clone(), profile_id.clone(), pin).await?;
    let row = sqlx::query("SELECT type_sources_json FROM doc_profiles WHERE id = ?")
        .bind(&profile_id)
        .fetch_one(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    let json: String = row
        .try_get("type_sources_json")
        .unwrap_or_else(|_| "{}".to_string());
    Ok(serde_json::from_str(&json).unwrap_or_default())
}

/// Save the source map (DCE-5-2).
#[tauri::command]
pub async fn save_type_sources(
    state: State<'_, AppState>,
    profile_id: String,
    pin: String,
    sources_json: String,
) -> Result<(), String> {
    let _ = unlock_doc_profile(state.clone(), profile_id.clone(), pin).await?;
    sqlx::query(
        "UPDATE doc_profiles SET type_sources_json = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?"
    )
    .bind(&sources_json).bind(&profile_id)
    .execute(&*state.pool).await.map_err(|e| e.to_string())?;
    Ok(())
}

// ── Organizational Standards commands (DCE-4) ────────────────────────────────

#[derive(serde::Serialize, serde::Deserialize, Clone)]
pub struct CompanyProfile {
    pub id: String,
    pub company_name: String,
    pub logo_path: Option<String>,
    pub primary_color: String,
    pub secondary_color: String,
    pub header_text: Option<String>,
    pub footer_text: Option<String>,
    pub disclaimer_json: String,
    pub created_at: String,
    pub updated_at: String,
}

/// Create a new company profile (DCE-4-1).
#[tauri::command]
pub async fn create_company_profile(
    state: State<'_, AppState>,
    company_name: String,
    primary_color: String,
    secondary_color: String,
    header_text: Option<String>,
    footer_text: Option<String>,
) -> Result<String, String> {
    let id = uuid::Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO doc_company_profiles (id, company_name, primary_color, secondary_color, header_text, footer_text)
         VALUES (?, ?, ?, ?, ?, ?)"
    )
    .bind(&id).bind(&company_name).bind(&primary_color).bind(&secondary_color)
    .bind(&header_text).bind(&footer_text)
    .execute(&*state.pool).await.map_err(|e| e.to_string())?;
    Ok(id)
}

/// List all company profiles.
#[tauri::command]
pub async fn list_company_profiles(
    state: State<'_, AppState>,
) -> Result<Vec<CompanyProfile>, String> {
    let rows = sqlx::query("SELECT * FROM doc_company_profiles ORDER BY company_name")
        .fetch_all(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(rows
        .iter()
        .map(|r| CompanyProfile {
            id: r.get("id"),
            company_name: r.get("company_name"),
            logo_path: r.try_get("logo_path").ok().flatten(),
            primary_color: r.get("primary_color"),
            secondary_color: r.get("secondary_color"),
            header_text: r.try_get("header_text").ok().flatten(),
            footer_text: r.try_get("footer_text").ok().flatten(),
            disclaimer_json: r
                .try_get("disclaimer_json")
                .unwrap_or_else(|_| "{}".to_string()),
            created_at: r.get("created_at"),
            updated_at: r.get("updated_at"),
        })
        .collect())
}

/// Link a personal profile to a company profile (DCE-4-2).
#[tauri::command]
pub async fn link_company_profile(
    state: State<'_, AppState>,
    profile_id: String,
    company_profile_id: Option<String>,
) -> Result<(), String> {
    sqlx::query("UPDATE doc_profiles SET company_profile_id = ? WHERE id = ?")
        .bind(&company_profile_id)
        .bind(&profile_id)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Get the company profile linked to a personal profile (DCE-4-3/4/5).
#[tauri::command]
pub async fn get_linked_company(
    state: State<'_, AppState>,
    profile_id: String,
) -> Result<Option<CompanyProfile>, String> {
    let row = sqlx::query("SELECT company_profile_id FROM doc_profiles WHERE id = ?")
        .bind(&profile_id)
        .fetch_optional(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    let cid: Option<String> = row.and_then(|r| r.try_get("company_profile_id").ok().flatten());
    match cid {
        None => Ok(None),
        Some(id) => {
            let cp = sqlx::query("SELECT * FROM doc_company_profiles WHERE id = ?")
                .bind(&id)
                .fetch_optional(&*state.pool)
                .await
                .map_err(|e| e.to_string())?;
            Ok(cp.map(|r| CompanyProfile {
                id: r.get("id"),
                company_name: r.get("company_name"),
                logo_path: r.try_get("logo_path").ok().flatten(),
                primary_color: r.get("primary_color"),
                secondary_color: r.get("secondary_color"),
                header_text: r.try_get("header_text").ok().flatten(),
                footer_text: r.try_get("footer_text").ok().flatten(),
                disclaimer_json: r
                    .try_get("disclaimer_json")
                    .unwrap_or_else(|_| "{}".to_string()),
                created_at: r.get("created_at"),
                updated_at: r.get("updated_at"),
            }))
        }
    }
}

// ── Facts Vault commands (DCE-2) ─────────────────────────────────────────────

#[derive(serde::Serialize, serde::Deserialize, Clone)]
pub struct VaultFact {
    pub id: String,
    pub category: String,
    pub label: String,
    pub value: String,
}

/// Get all facts from the vault (PIN required). DCE-2-1
#[tauri::command]
pub async fn get_facts_vault(
    state: State<'_, AppState>,
    profile_id: String,
    pin: String,
) -> Result<Vec<VaultFact>, String> {
    let _ = unlock_doc_profile(state.clone(), profile_id.clone(), pin.clone()).await?;
    let row = sqlx::query("SELECT facts_vault_enc FROM doc_profiles WHERE id = ?")
        .bind(&profile_id)
        .fetch_one(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    let enc: Option<Vec<u8>> = row.try_get("facts_vault_enc").ok().flatten();
    match enc {
        None => Ok(vec![]),
        Some(blob) if blob.is_empty() => Ok(vec![]),
        Some(blob) => {
            let plain = decrypt_bytes_async(&blob).await?;
            serde_json::from_slice::<Vec<VaultFact>>(&plain).map_err(|e| e.to_string())
        }
    }
}

/// Save the full facts vault (PIN required, replaces all). DCE-2-4
#[tauri::command]
pub async fn save_facts_vault(
    state: State<'_, AppState>,
    profile_id: String,
    pin: String,
    facts: Vec<VaultFact>,
) -> Result<(), String> {
    let _ = unlock_doc_profile(state.clone(), profile_id.clone(), pin).await?;
    let plain = serde_json::to_vec(&facts).map_err(|e| e.to_string())?;
    let enc = encrypt_bytes_async(&plain).await?;
    sqlx::query(
        "UPDATE doc_profiles SET facts_vault_enc = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?"
    )
    .bind(&enc).bind(&profile_id)
    .execute(&*state.pool).await.map_err(|e| e.to_string())?;
    Ok(())
}

/// Add a single fact to the vault without re-reading the whole vault (convenience). DCE-2-2
#[tauri::command]
pub async fn add_vault_fact(
    state: State<'_, AppState>,
    profile_id: String,
    pin: String,
    category: String,
    label: String,
    value: String,
) -> Result<(), String> {
    let mut facts = get_facts_vault(state.clone(), profile_id.clone(), pin.clone()).await?;
    facts.push(VaultFact {
        id: uuid::Uuid::new_v4().to_string(),
        category,
        label,
        value,
    });
    save_facts_vault(state, profile_id, pin, facts).await
}

// ── Document Intelligence — Pattern Learning (DCE-9) ─────────────────────────

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct DocumentPattern {
    pub pattern_type: String, // "style" | "section" | "terminology"
    pub description: String,
    pub value: String, // detected value (e.g., "Georgia 11pt", "Summary, Skills, Experience")
    pub confidence: f64, // 0.0-1.0
}

/// Analyze document history to detect consistent patterns (DCE-9-1/2/3).
/// Requires ≥3 documents of the same type to produce meaningful patterns.
#[tauri::command]
pub async fn detect_document_patterns(
    state: State<'_, AppState>,
    profile_id: String,
    doc_type: String,
) -> Result<Vec<DocumentPattern>, String> {
    // Load all content from documents of this type
    let rows = sqlx::query(
        "SELECT content_json FROM doc_documents WHERE profile_id = ? AND doc_type = ? ORDER BY updated_at DESC LIMIT 10"
    )
    .bind(&profile_id).bind(&doc_type)
    .fetch_all(&*state.pool).await.map_err(|e| e.to_string())?;

    if rows.len() < 3 {
        return Ok(vec![]); // Need at least 3 docs for pattern detection
    }

    let mut patterns: Vec<DocumentPattern> = Vec::new();

    // DCE-9-1: Style preference learning
    let mut font_counts: std::collections::HashMap<String, usize> =
        std::collections::HashMap::new();
    let mut size_counts: std::collections::HashMap<String, usize> =
        std::collections::HashMap::new();

    for row in &rows {
        let json: String = row.get("content_json");
        if let Ok(doc) = serde_json::from_str::<serde_json::Value>(&json) {
            if let Some(font) = doc["style"]["font_family"].as_str() {
                *font_counts.entry(font.to_string()).or_insert(0) += 1;
            }
            if let Some(size) = doc["style"]["font_size"].as_i64() {
                *size_counts.entry(size.to_string()).or_insert(0) += 1;
            }
        }
    }

    if let Some((top_font, count)) = font_counts.iter().max_by_key(|e| e.1) {
        if *count >= rows.len() * 2 / 3 {
            patterns.push(DocumentPattern {
                pattern_type: "style".to_string(),
                description: format!("You always use {} font", top_font),
                value: top_font.clone(),
                confidence: *count as f64 / rows.len() as f64,
            });
        }
    }

    if let Some((top_size, count)) = size_counts.iter().max_by_key(|e| e.1) {
        if *count >= rows.len() * 2 / 3 {
            patterns.push(DocumentPattern {
                pattern_type: "style".to_string(),
                description: format!("You always use {}pt font size", top_size),
                value: top_size.clone(),
                confidence: *count as f64 / rows.len() as f64,
            });
        }
    }

    // DCE-9-3: Section preference learning
    let mut section_combos: std::collections::HashMap<String, usize> =
        std::collections::HashMap::new();
    for row in &rows {
        let json: String = row.get("content_json");
        if let Ok(doc) = serde_json::from_str::<serde_json::Value>(&json) {
            let headings: Vec<String> = doc["blocks"]
                .as_array()
                .unwrap_or(&vec![])
                .iter()
                .filter(|b| b["type"].as_str() == Some("heading") && b["level"].as_i64() == Some(2))
                .filter_map(|b| b["text"].as_str().map(|s| s.to_string()))
                .collect();
            if !headings.is_empty() {
                let combo = headings.join(", ");
                *section_combos.entry(combo).or_insert(0) += 1;
            }
        }
    }

    if let Some((sections, count)) = section_combos.iter().max_by_key(|e| e.1) {
        if *count >= rows.len() / 2 {
            patterns.push(DocumentPattern {
                pattern_type: "section".to_string(),
                description: format!("Your {} documents always include these sections", doc_type),
                value: sections.clone(),
                confidence: *count as f64 / rows.len() as f64,
            });
        }
    }

    Ok(patterns)
}

// ── Document commands ─────────────────────────────────────────────────────────

#[tauri::command]
pub async fn list_doc_documents(
    state: State<'_, AppState>,
    profile_id: String,
) -> Result<Vec<DocSummary>, String> {
    let rows = sqlx::query(
        "SELECT id, profile_id, doc_type, title, version, updated_at
         FROM doc_documents WHERE profile_id = ? ORDER BY updated_at DESC",
    )
    .bind(&profile_id)
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .iter()
        .map(|r| DocSummary {
            id: r.get("id"),
            profile_id: r.get("profile_id"),
            doc_type: r.get("doc_type"),
            title: r.get("title"),
            version: r.get("version"),
            updated_at: r.get("updated_at"),
        })
        .collect())
}

#[tauri::command]
pub async fn create_doc_document(
    state: State<'_, AppState>,
    profile_id: String,
    doc_type: String,
    title: String,
) -> Result<String, String> {
    let id = Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO doc_documents (id, profile_id, doc_type, title, content_json)
         VALUES (?, ?, ?, ?, '{}')",
    )
    .bind(&id)
    .bind(&profile_id)
    .bind(&doc_type)
    .bind(&title)
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;
    Ok(id)
}

#[tauri::command]
pub async fn get_doc_document(
    state: State<'_, AppState>,
    doc_id: String,
) -> Result<serde_json::Value, String> {
    let row = sqlx::query(
        "SELECT id, profile_id, doc_type, title, content_json, version, created_at, updated_at
         FROM doc_documents WHERE id = ?",
    )
    .bind(&doc_id)
    .fetch_one(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    let content_str: String = row.get("content_json");
    let content: serde_json::Value = serde_json::from_str(&content_str).unwrap_or_default();

    Ok(serde_json::json!({
        "id":         row.get::<String,_>("id"),
        "profile_id": row.get::<String,_>("profile_id"),
        "doc_type":   row.get::<String,_>("doc_type"),
        "title":      row.get::<String,_>("title"),
        "content":    content,
        "version":    row.get::<i64,_>("version"),
        "created_at": row.get::<String,_>("created_at"),
        "updated_at": row.get::<String,_>("updated_at"),
    }))
}

#[tauri::command]
pub async fn save_doc_document(
    state: State<'_, AppState>,
    doc_id: String,
    title: String,
    content_json: String,
    version_notes: Option<String>,
) -> Result<(), String> {
    // Snapshot current version before overwriting
    let current = sqlx::query("SELECT content_json, version FROM doc_documents WHERE id = ?")
        .bind(&doc_id)
        .fetch_optional(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;

    if let Some(cur) = current {
        let old_content: String = cur.get("content_json");
        let old_version: i64 = cur.get("version");

        if old_content != content_json {
            let snap_id = Uuid::new_v4().to_string();
            sqlx::query(
                "INSERT INTO doc_versions (id, document_id, version_num, content_json, notes)
                 VALUES (?, ?, ?, ?, ?)",
            )
            .bind(&snap_id)
            .bind(&doc_id)
            .bind(old_version)
            .bind(&old_content)
            .bind(&version_notes)
            .execute(&*state.pool)
            .await
            .map_err(|e| eprintln!("[More AI] doc_versions insert failed: {e}"))
            .ok();
        }
    }

    sqlx::query(
        "UPDATE doc_documents
         SET title = ?, content_json = ?, version = version + 1,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
         WHERE id = ?",
    )
    .bind(&title)
    .bind(&content_json)
    .bind(&doc_id)
    .execute(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(())
}

#[tauri::command]
pub async fn delete_doc_document(state: State<'_, AppState>, doc_id: String) -> Result<(), String> {
    sqlx::query("DELETE FROM doc_documents WHERE id = ?")
        .bind(&doc_id)
        .execute(&*state.pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn list_doc_versions(
    state: State<'_, AppState>,
    doc_id: String,
) -> Result<Vec<serde_json::Value>, String> {
    let rows = sqlx::query(
        "SELECT id, version_num, notes, created_at FROM doc_versions
         WHERE document_id = ? ORDER BY version_num DESC",
    )
    .bind(&doc_id)
    .fetch_all(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .iter()
        .map(|r| {
            serde_json::json!({
                "id":          r.get::<String,_>("id"),
                "version_num": r.get::<i64,_>("version_num"),
                "notes":       r.try_get::<String,_>("notes").ok(),
                "created_at":  r.get::<String,_>("created_at"),
            })
        })
        .collect())
}

#[tauri::command]
pub async fn restore_doc_version(
    state: State<'_, AppState>,
    doc_id: String,
    version_id: String,
) -> Result<serde_json::Value, String> {
    let row = sqlx::query("SELECT content_json FROM doc_versions WHERE id = ? AND document_id = ?")
        .bind(&version_id)
        .bind(&doc_id)
        .fetch_one(&*state.pool)
        .await
        .map_err(|_| "Version not found.".to_string())?;

    let content_str: String = row.get("content_json");
    let content: serde_json::Value = serde_json::from_str(&content_str).unwrap_or_default();
    Ok(content)
}

// ── Helpers ───────────────────────────────────────────────────────────────────

fn base64_encode(data: &[u8]) -> String {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.encode(data)
}

fn base64_decode(s: &str) -> Result<Vec<u8>, String> {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD
        .decode(s)
        .map_err(|e| format!("Base64 decode error: {e}"))
}

// ── AI message command ────────────────────────────────────────────────────────

#[derive(serde::Deserialize)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
}

/// Send a message to the AI for document building.
///
/// When `model_id` is provided and non-empty the model is looked up by its DB id
/// and routed to the correct provider.  When absent (or empty) the command falls
/// back to the previous auto-selection order: Anthropic → OpenAI → OpenRouter →
/// Ollama, so existing callers that omit the field keep working unchanged.
#[tauri::command]
pub async fn doc_creator_ai_message(
    state: State<'_, AppState>,
    system_prompt: String,
    messages: Vec<ChatMessage>,
    model_id: Option<String>,
) -> Result<String, String> {
    // ── Explicit model requested by the user ────────────────────────────────
    if let Some(ref mid) = model_id {
        if !mid.is_empty() {
            let row = sqlx::query(
                "SELECT model_name, provider_type, endpoint_url, api_key_ref \
                 FROM models WHERE id = ? LIMIT 1",
            )
            .bind(mid)
            .fetch_optional(&*state.pool)
            .await
            .map_err(|e| e.to_string())?;

            if let Some(r) = row {
                let model_name: String = r.get("model_name");
                let provider: String = r.get("provider_type");
                let endpoint: String = r
                    .get::<Option<String>, _>("endpoint_url")
                    .unwrap_or_default();
                let key_ref: String = r
                    .get::<Option<String>, _>("api_key_ref")
                    .unwrap_or_default();

                match provider.as_str() {
                    "anthropic" => {
                        let key = crate::key_store::retrieve_key("direct_key_anthropic")
                            .await
                            .unwrap_or_default();
                        if key.is_empty() {
                            return Err(
                                "Anthropic API key not configured — Settings → Services.".into()
                            );
                        }
                        return anthropic_chat(&key, &model_name, &system_prompt, &messages).await;
                    }
                    "openai" => {
                        let key = crate::key_store::retrieve_key("direct_key_openai")
                            .await
                            .unwrap_or_default();
                        if key.is_empty() {
                            return Err(
                                "OpenAI API key not configured — Settings → Services.".into()
                            );
                        }
                        return openai_chat(&key, &system_prompt, &messages).await;
                    }
                    "openrouter" => {
                        let key = crate::key_store::retrieve_key("direct_key_openrouter")
                            .await
                            .unwrap_or_default();
                        if key.is_empty() {
                            return Err(
                                "OpenRouter API key not configured — Settings → Services.".into()
                            );
                        }
                        return openrouter_chat(&key, &model_name, &system_prompt, &messages).await;
                    }
                    "ollama" | "local" => {
                        // Ollama native API (/api/chat)
                        let base = if endpoint.is_empty() {
                            "http://127.0.0.1:11434".to_string()
                        } else {
                            endpoint.clone()
                        };
                        return ollama_chat_model(&model_name, &base, &system_prompt, &messages)
                            .await;
                    }
                    "llama_cpp" | "bitnet" => {
                        // BitNet / llama.cpp: OpenAI-compat API, defaults to port 11435
                        let base = if endpoint.is_empty() {
                            "http://127.0.0.1:11435".to_string()
                        } else {
                            endpoint.clone()
                        };
                        return openai_compat_chat(
                            "",
                            &base,
                            &model_name,
                            &system_prompt,
                            &messages,
                        )
                        .await;
                    }
                    "lm_studio" => {
                        // LM Studio: OpenAI-compat API, defaults to port 1234
                        let base = if endpoint.is_empty() {
                            "http://127.0.0.1:1234".to_string()
                        } else {
                            endpoint.clone()
                        };
                        return openai_compat_chat(
                            "",
                            &base,
                            &model_name,
                            &system_prompt,
                            &messages,
                        )
                        .await;
                    }
                    "vllm" => {
                        // vLLM: OpenAI-compat API, defaults to port 8000
                        let base = if endpoint.is_empty() {
                            "http://127.0.0.1:8000".to_string()
                        } else {
                            endpoint.clone()
                        };
                        return openai_compat_chat(
                            "",
                            &base,
                            &model_name,
                            &system_prompt,
                            &messages,
                        )
                        .await;
                    }
                    _ => {
                        // Generic OpenAI-compatible endpoint
                        let key_name = if key_ref.is_empty() {
                            format!("direct_key_{}", provider)
                        } else {
                            key_ref
                        };
                        let key = crate::key_store::retrieve_key(&key_name)
                            .await
                            .unwrap_or_default();
                        if !endpoint.is_empty() {
                            return openai_compat_chat(
                                &key,
                                &endpoint,
                                &model_name,
                                &system_prompt,
                                &messages,
                            )
                            .await;
                        }
                    }
                }
            }
        }
    }

    // ── Auto-selection fallback (original behaviour) ─────────────────────────
    let anthropic_key = crate::key_store::retrieve_key("direct_key_anthropic")
        .await
        .unwrap_or_default();

    if !anthropic_key.is_empty() {
        let ant_model = sqlx::query_scalar::<_, String>(
            "SELECT model_name FROM models WHERE enabled = 1 AND provider_type = 'anthropic' LIMIT 1"
        )
        .fetch_optional(&*state.pool).await.ok().flatten()
        .unwrap_or_else(|| "claude-sonnet-4-6".to_string());
        return anthropic_chat(&anthropic_key, &ant_model, &system_prompt, &messages).await;
    }

    let openai_key = crate::key_store::retrieve_key("direct_key_openai")
        .await
        .unwrap_or_default();
    if !openai_key.is_empty() {
        return openai_chat(&openai_key, &system_prompt, &messages).await;
    }

    let row = sqlx::query(
        "SELECT model_name, provider_type FROM models WHERE enabled = 1 AND provider_type IN ('anthropic','openai','openrouter')
         ORDER BY CASE provider_type WHEN 'anthropic' THEN 1 WHEN 'openai' THEN 2 ELSE 3 END LIMIT 1"
    )
    .fetch_optional(&*state.pool)
    .await
    .map_err(|e| e.to_string())?;

    if let Some(r) = row {
        let provider: String = r.get("provider_type");
        let model_name: String = r.get("model_name");
        match provider.as_str() {
            "anthropic" => {
                return anthropic_chat(&anthropic_key, &model_name, &system_prompt, &messages).await
            }
            "openai" => return openai_chat(&openai_key, &system_prompt, &messages).await,
            "openrouter" => {
                let or_key = crate::key_store::retrieve_key("direct_key_openrouter")
                    .await
                    .unwrap_or_default();
                if or_key.is_empty() {
                    return Err(
                        "OpenRouter API key not configured — go to Settings → Services to add it."
                            .into(),
                    );
                }
                return openrouter_chat(&or_key, &model_name, &system_prompt, &messages).await;
            }
            _ => {}
        }
    }

    ollama_chat(&system_prompt, &messages).await
}

async fn anthropic_chat(
    api_key: &str,
    model: &str,
    system: &str,
    messages: &[ChatMessage],
) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;

    let msgs: Vec<serde_json::Value> = messages
        .iter()
        .map(|m| {
            serde_json::json!({
                "role": m.role, "content": m.content
            })
        })
        .collect();

    let body = serde_json::json!({
        "model": model,
        "max_tokens": 4096,
        "system": system,
        "messages": msgs,
    });

    let resp = client
        .post("https://api.anthropic.com/v1/messages")
        .header("x-api-key", api_key)
        .header("anthropic-version", "2023-06-01")
        .json(&body)
        .send()
        .await
        .map_err(|e| e.to_string())?;

    if !resp.status().is_success() {
        let err = resp.text().await.unwrap_or_default();
        return Err(format!("Anthropic error: {err}"));
    }

    let val: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let text = val["content"][0]["text"]
        .as_str()
        .unwrap_or("No response")
        .to_string();
    Ok(text)
}

async fn openai_chat(
    api_key: &str,
    system: &str,
    messages: &[ChatMessage],
) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;

    let mut msgs = vec![serde_json::json!({ "role": "system", "content": system })];
    for m in messages {
        msgs.push(serde_json::json!({ "role": m.role, "content": m.content }));
    }

    let body = serde_json::json!({
        "model": "gpt-4o",
        "max_tokens": 4096,
        "messages": msgs,
    });

    let resp = client
        .post("https://api.openai.com/v1/chat/completions")
        .bearer_auth(api_key)
        .json(&body)
        .send()
        .await
        .map_err(|e| e.to_string())?;

    if !resp.status().is_success() {
        let err = resp.text().await.unwrap_or_default();
        return Err(format!("OpenAI error: {err}"));
    }

    let val: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let text = val["choices"][0]["message"]["content"]
        .as_str()
        .unwrap_or("No response")
        .to_string();
    Ok(text)
}

/// CAT-8-003 / CAT-11-001: OpenRouter chat implementation.
async fn openrouter_chat(
    api_key: &str,
    model: &str,
    system: &str,
    messages: &[ChatMessage],
) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;

    let mut msgs = vec![serde_json::json!({ "role": "system", "content": system })];
    for m in messages {
        msgs.push(serde_json::json!({ "role": m.role, "content": m.content }));
    }

    let body = serde_json::json!({
        "model": model,
        "max_tokens": 4096,
        "messages": msgs,
    });

    let resp = client
        .post("https://openrouter.ai/api/v1/chat/completions")
        .bearer_auth(api_key)
        .header("HTTP-Referer", "https://moreai.trierosai.com")
        .json(&body)
        .send()
        .await
        .map_err(|e| e.to_string())?;

    if !resp.status().is_success() {
        let err = resp.text().await.unwrap_or_default();
        return Err(format!("OpenRouter error: {err}"));
    }

    let val: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let text = val["choices"][0]["message"]["content"]
        .as_str()
        .unwrap_or("No response")
        .to_string();
    Ok(text)
}

/// Ollama/llama.cpp chat with an explicit model name and base URL.
/// Ollama native /api/chat endpoint.
/// - Adds keep_alive so the model stays loaded between Doc Creator turns.
/// - Checks HTTP status so errors surface as real error messages not silent "No response".
async fn ollama_chat_model(
    model: &str,
    base_url: &str,
    system: &str,
    messages: &[ChatMessage],
) -> Result<String, String> {
    // Strip any path suffixes so we always build from the daemon base URL
    let mut base = base_url.trim_end_matches('/').to_string();
    for suffix in [
        "/v1/chat/completions",
        "/v1/completions",
        "/api/chat",
        "/api/generate",
        "/v1",
    ] {
        if base.ends_with(suffix) {
            base.truncate(base.len() - suffix.len());
            break;
        }
    }
    if base.is_empty() {
        base = "http://127.0.0.1:11434".to_string();
    }
    let url = format!("{}/api/chat", base);

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;
    let mut msgs = vec![serde_json::json!({ "role": "system", "content": system })];
    for m in messages {
        msgs.push(serde_json::json!({ "role": m.role, "content": m.content }));
    }
    let body = serde_json::json!({
        "model": model,
        "messages": msgs,
        "stream": false,
        "keep_alive": "30m"  // keep model loaded between Doc Creator turns
    });
    let resp = client
        .post(&url)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Ollama request failed ({url}): {e}"))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let body_text = resp.text().await.unwrap_or_default();
        return Err(format!(
            "Ollama HTTP {status}: {}",
            body_text.chars().take(300).collect::<String>()
        ));
    }
    let val: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    Ok(val["message"]["content"]
        .as_str()
        .unwrap_or("No response")
        .to_string())
}

/// Generic OpenAI-compatible chat (for custom endpoints, LM Studio, vLLM, etc.)
/// Handles URL normalization so callers can pass any of:
///   http://127.0.0.1:1234 | http://127.0.0.1:1234/v1 | http://127.0.0.1:1234/v1/chat/completions
async fn openai_compat_chat(
    api_key: &str,
    endpoint: &str,
    model: &str,
    system: &str,
    messages: &[ChatMessage],
) -> Result<String, String> {
    let base = endpoint.trim().trim_end_matches('/');
    let url = if base.ends_with("/v1/chat/completions") || base.ends_with("/chat/completions") {
        base.to_string()
    } else if base.ends_with("/v1") {
        format!("{base}/chat/completions")
    } else if base.is_empty() {
        // Should not happen — caller must provide an endpoint
        return Err(
            "No endpoint URL configured for this model. Check Settings → Local LLM.".to_string(),
        );
    } else {
        format!("{base}/v1/chat/completions")
    };
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;
    let mut msgs = vec![serde_json::json!({ "role": "system", "content": system })];
    for m in messages {
        msgs.push(serde_json::json!({ "role": m.role, "content": m.content }));
    }
    let body = serde_json::json!({ "model": model, "messages": msgs, "max_tokens": 4096 });
    let mut req = client.post(&url).json(&body);
    if !api_key.is_empty() {
        req = req.bearer_auth(api_key);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("Request to {url} failed: {e}"))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let body_text = resp.text().await.unwrap_or_default();
        return Err(format!(
            "HTTP {status} from {url}: {}",
            body_text.chars().take(300).collect::<String>()
        ));
    }
    let val: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    Ok(val["choices"][0]["message"]["content"]
        .as_str()
        .unwrap_or("No response")
        .to_string())
}

async fn ollama_chat(system: &str, messages: &[ChatMessage]) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;

    // CAT-11-002: Query Ollama for the first available model instead of hardcoding "llama3"
    let model = {
        let tags: serde_json::Value = client
            .get("http://127.0.0.1:11434/api/tags")
            .timeout(std::time::Duration::from_secs(5))
            .send()
            .await
            .map_err(|e| format!("Ollama unreachable — add an API key or start Ollama: {e}"))?
            .json()
            .await
            .unwrap_or(serde_json::json!({}));
        tags["models"]
            .as_array()
            .and_then(|arr| arr.first())
            .and_then(|m| m["name"].as_str())
            .unwrap_or("llama3")
            .to_string()
    };

    let mut msgs = vec![serde_json::json!({ "role": "system", "content": system })];
    for m in messages {
        msgs.push(serde_json::json!({ "role": m.role, "content": m.content }));
    }

    let body = serde_json::json!({
        "model": model,
        "messages": msgs,
        "stream": false,
    });

    let resp = client
        .post("http://127.0.0.1:11434/api/chat")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Ollama chat failed: {e}"))?;

    let val: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let text = val["message"]["content"]
        .as_str()
        .unwrap_or("No response")
        .to_string();
    Ok(text)
}
