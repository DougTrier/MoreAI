// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! key_store.rs — API Key Storage (SEC-18)
//! ==========================================
//! Implements the tiered key storage strategy required by SEC-18:
//!
//!   1. OS credential vault — Windows Credential Manager, macOS Keychain,
//!      or Linux Secret Service via the `keyring` crate (PRIMARY).
//!   2. AES-256-GCM encrypted SQLite — only when the vault is unavailable
//!      (headless servers, CI, vault locked at startup) (FALLBACK).
//!
//! ISOLATED KEYS DATABASE
//! -----------------------
//! API keys are stored in a SEPARATE `keys.db` file managed by this module.
//! This database is NEVER subject to SQLx migrations, so resetting or
//! rebuilding the main `more_ai.db` during development never loses credentials.
//! The pool is initialised once at app startup via `set_keys_pool()` and
//! stored in a process-global OnceLock. Public functions do not take a pool
//! parameter — they use the global internally.
//!
//! RULES (SEC-1 through SEC-6, SEC-18):
//! - Raw API keys are NEVER written to any log
//! - Raw API keys are NEVER returned to React
//! - Decrypted key lives in memory only for the duration of use
//! - api_key_ref in the models table is a service-name lookup, not the key
//!
//! -- EXPORTS --
//!   set_keys_pool(pool)              -> ()       [called once at startup]
//!   store_key(model_id, key)         -> Result<(), String>
//!   retrieve_key(model_id)           -> Result<String, String>
//!   delete_key(model_id)             -> Result<(), String>
//!   get_key_hint(model_id)           -> String
//!   clear_all_keys()                 -> Result<u64, String>
//!   get_vault_model_ids()            -> Vec<String>
//!   key_hint(key)                    -> String  (last 4 chars only)

#[cfg(any(not(windows), test))]
use aes_gcm::aead::OsRng;
use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Key, Nonce,
};
use argon2::{password_hash::SaltString, Argon2, PasswordHasher};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
#[cfg(any(not(windows), test))]
use rand::RngCore;
use sqlx::SqlitePool;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

pub const KEYRING_SERVICE: &str = "more-ai-by-trier-os";

static KEYS_POOL: OnceLock<SqlitePool> = OnceLock::new();
static KEYS_INIT_ERROR: OnceLock<String> = OnceLock::new();
static KEY_STORE_WARNINGS: OnceLock<Mutex<Vec<String>>> = OnceLock::new();
static KEY_STORE_SENTINEL_PATH: OnceLock<PathBuf> = OnceLock::new();

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyStoreHealthStatus {
    pub available: bool,
    pub status: String,
    pub degraded_reason: Option<String>,
}

/// Called exactly once at app startup after `db::init_keys_db` returns.
pub fn set_keys_pool(pool: SqlitePool) {
    let _ = KEYS_POOL.set(pool);
}

/// Called once when `keys.db` cannot initialize. The message is kept separate
/// from API-key data and is safe to expose in redacted diagnostics.
pub fn record_init_error(error: impl Into<String>) {
    let _ = KEYS_INIT_ERROR.set(error.into());
}

pub fn record_health_warning(warning: impl Into<String>) {
    let warnings = KEY_STORE_WARNINGS.get_or_init(|| Mutex::new(Vec::new()));
    if let Ok(mut guard) = warnings.lock() {
        let warning = warning.into();
        if !guard.iter().any(|existing| existing == &warning) {
            guard.push(warning);
        }
    }
}

pub fn set_key_store_sentinel_path(path: PathBuf) {
    let _ = KEY_STORE_SENTINEL_PATH.set(path);
}

pub fn key_store_has_contained_keys_marker() -> bool {
    KEY_STORE_SENTINEL_PATH
        .get()
        .and_then(|path| std::fs::read_to_string(path).ok())
        .map(|content| content.contains("ever_contained_keys=true"))
        .unwrap_or(false)
}

pub fn mark_key_store_has_contained_keys() {
    let Some(path) = KEY_STORE_SENTINEL_PATH.get() else {
        return;
    };

    if let Some(parent) = path.parent() {
        if let Err(error) = std::fs::create_dir_all(parent) {
            record_health_warning(format!(
                "Key-store sentinel directory could not be created: {error}"
            ));
            return;
        }
    }

    let content = format!(
        "version=1\never_contained_keys=true\nupdated_at={}\n",
        chrono::Utc::now().to_rfc3339()
    );
    if let Err(error) = std::fs::write(path, content.as_bytes()) {
        record_health_warning(format!("Key-store sentinel could not be written: {error}"));
    }
}

pub fn key_store_available() -> bool {
    KEYS_POOL.get().is_some()
}

pub fn key_store_health() -> KeyStoreHealthStatus {
    let available = key_store_available();
    let warning = KEY_STORE_WARNINGS
        .get()
        .and_then(|warnings| warnings.lock().ok())
        .and_then(|guard| guard.first().cloned());
    KeyStoreHealthStatus {
        available,
        status: if !available {
            "degraded".to_string()
        } else if warning.is_some() {
            "warning".to_string()
        } else {
            "ok".to_string()
        },
        degraded_reason: if !available {
            Some(
                KEYS_INIT_ERROR
                    .get()
                    .cloned()
                    .unwrap_or_else(|| "keys.db did not initialize during startup".to_string()),
            )
        } else {
            warning
        },
    }
}

#[tauri::command]
pub fn get_key_store_health() -> KeyStoreHealthStatus {
    key_store_health()
}

/// Returns the keys pool, or an Err if the DB failed to initialize at startup.
/// This prevents a panic if keys.db was unavailable (disk full, permissions, etc.)
/// and lets callers return a descriptive error to the user instead.
fn get_pool() -> Result<&'static SqlitePool, String> {
    KEYS_POOL.get().ok_or_else(|| {
        let detail = KEYS_INIT_ERROR
            .get()
            .map(|e| format!(" Startup detail: {e}"))
            .unwrap_or_default();
        format!(
            "[More AI] Keys database is unavailable (initialization failed at startup). \
             API/direct models cannot be treated as ready until keys.db is repaired or keys are re-saved.{detail}"
        )
    })
}

/// Returns last 4 characters of a key for display hints only.
/// Never use this to reconstruct or validate the key.
pub fn key_hint(key: &str) -> String {
    let chars: Vec<char> = key.chars().collect();
    if chars.len() <= 8 {
        "****".to_string()
    } else {
        format!(
            "...{}",
            &chars[chars.len() - 4..].iter().collect::<String>()
        )
    }
}

/// Store an API key for a model.
/// SEC-18: Windows uses DPAPI envelopes. Other platforms prefer the OS vault
/// and retain the legacy encrypted SQLite fallback if their vault is unavailable.
pub async fn store_key(model_id: &str, raw_key: &str) -> Result<(), String> {
    if try_store_in_vault(model_id, raw_key) {
        store_vault_marker(model_id, raw_key).await?;
        verify_stored_key_roundtrip(model_id, raw_key).await
    } else {
        store_key_encrypted(model_id, raw_key).await
    }
}

/// Retrieve an API key for a model.
/// Reads from whichever backend `store_key` chose — vault or encrypted SQLite.
/// Returns empty string if no key is stored (local/keyless model).
pub async fn retrieve_key(model_id: &str) -> Result<String, String> {
    let pool = get_pool()?;

    let row = sqlx::query("SELECT encrypted_key FROM api_keys WHERE model_id = ?")
        .bind(model_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| format!("DB error retrieving key ref: {e}"))?;

    use sqlx::Row;
    match row {
        None => Ok(String::new()), // no row = local/keyless model
        Some(r) => {
            let enc: String = r.try_get("encrypted_key").unwrap_or_default();
            if enc == "__vault__" {
                keyring::Entry::new(KEYRING_SERVICE, model_id)
                    .map_err(|e| format!("Keyring entry failed: {e}"))?
                    .get_password()
                    .map_err(|_| {
                        "API key must be re-saved — please edit the model and enter the key again"
                            .to_string()
                    })
            } else {
                decrypt_stored_key(&enc)
            }
        }
    }
}

/// Delete an API key for a model from whichever backend holds it.
pub async fn delete_key(model_id: &str) -> Result<(), String> {
    let pool = get_pool()?;
    use sqlx::Row;

    let row = sqlx::query("SELECT encrypted_key FROM api_keys WHERE model_id = ?")
        .bind(model_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| format!("DB error: {e}"))?;

    if let Some(r) = row {
        let enc: String = r.try_get("encrypted_key").unwrap_or_default();
        if enc == "__vault__" {
            if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, model_id) {
                let _ = entry.delete_credential();
            }
        }
    }

    sqlx::query("DELETE FROM api_keys WHERE model_id = ?")
        .bind(model_id)
        .execute(pool)
        .await
        .map_err(|e| format!("Failed to delete key record: {e}"))?;

    Ok(())
}

/// Get the key_hint (last 4 chars) for a model. Returns empty string if no key stored.
pub async fn get_key_hint(model_id: &str) -> String {
    let pool = match get_pool() {
        Ok(p) => p,
        Err(_) => return String::new(),
    };
    use sqlx::Row;

    let row = sqlx::query("SELECT key_hint FROM api_keys WHERE model_id = ?")
        .bind(model_id)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten();

    match row {
        None => String::new(),
        Some(r) => r
            .try_get::<Option<String>, _>("key_hint")
            .ok()
            .flatten()
            .unwrap_or_default(),
    }
}

/// Delete all stored API keys. Returns count of deleted rows.
pub async fn clear_all_keys() -> Result<u64, String> {
    let pool = get_pool()?;

    // Best-effort: remove vault entries for any vault-stored keys
    let vault_ids = get_vault_model_ids().await;
    for id in vault_ids {
        if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, &id) {
            let _ = entry.delete_credential();
        }
    }

    let n = sqlx::query("DELETE FROM api_keys")
        .execute(pool)
        .await
        .map_err(|e| format!("Failed to clear API keys: {e}"))?
        .rows_affected();

    Ok(n)
}

/// Returns model_ids of keys stored via OS vault. Used for cleanup before bulk deletes.
pub async fn get_vault_model_ids() -> Vec<String> {
    let pool = match get_pool() {
        Ok(p) => p,
        Err(_) => return Vec::new(),
    };
    use sqlx::Row;

    sqlx::query("SELECT model_id FROM api_keys WHERE encrypted_key = '__vault__'")
        .fetch_all(pool)
        .await
        .unwrap_or_default()
        .into_iter()
        .filter_map(|r| r.try_get::<String, _>("model_id").ok())
        .collect()
}

/// One-time startup migration: copy any rows from `main_pool.api_keys` into
/// the new `keys.db` if it is empty. Ensures existing users don't lose keys
/// when upgrading to the isolated-DB scheme.
pub async fn migrate_keys_from_main(main_pool: &SqlitePool) {
    let keys_pool = match get_pool() {
        Ok(p) => p,
        Err(_) => return,
    };
    use sqlx::Row;

    // Only migrate if keys.db is currently empty
    let existing: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM api_keys")
        .fetch_one(keys_pool)
        .await
        .unwrap_or(0);

    if existing > 0 {
        return;
    }

    // Copy rows from main DB (which still has api_keys from migration 0005)
    let rows = sqlx::query(
        "SELECT id, model_id, encrypted_key, key_hint, created_at, updated_at FROM api_keys",
    )
    .fetch_all(main_pool)
    .await
    .unwrap_or_default();

    let count = rows.len();
    if count == 0 {
        return;
    }

    for r in &rows {
        let id: String = r.try_get("id").unwrap_or_default();
        let model_id: String = r.try_get("model_id").unwrap_or_default();
        let enc: String = r.try_get("encrypted_key").unwrap_or_default();
        let hint: Option<String> = r.try_get("key_hint").ok().flatten();
        let created: String = r.try_get("created_at").unwrap_or_default();
        let updated: String = r.try_get("updated_at").unwrap_or_default();

        let _ = sqlx::query(
            "INSERT OR IGNORE INTO api_keys (id, model_id, encrypted_key, key_hint, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)"
        )
        .bind(&id).bind(&model_id).bind(&enc).bind(&hint).bind(&created).bind(&updated)
        .execute(keys_pool)
        .await;
    }

    println!(
        "[More AI] Migrated {} API key(s) from main DB to keys.db",
        count
    );
    mark_key_store_has_contained_keys();
}

/// Rewrap legacy hostname-derived AES records with Windows DPAPI.
/// Safe to run on every startup: existing DPAPI envelopes are left unchanged.
pub async fn migrate_legacy_keys_to_dpapi() -> Result<u64, String> {
    #[cfg(not(windows))]
    {
        return Ok(0);
    }

    #[cfg(windows)]
    {
        use sqlx::Row;

        let pool = get_pool()?;
        let rows = sqlx::query(
            "SELECT model_id, encrypted_key FROM api_keys WHERE encrypted_key <> '__vault__'",
        )
        .fetch_all(pool)
        .await
        .map_err(|e| format!("Failed to load encrypted keys for DPAPI migration: {e}"))?;

        let mut migrated = 0;
        for row in rows {
            let model_id: String = row.try_get("model_id").unwrap_or_default();
            let encoded: String = row.try_get("encrypted_key").unwrap_or_default();

            if crate::phase2_windows_dpapi::decode_key_from_storage(&encoded).is_ok() {
                continue;
            }

            let rewrapped = crate::phase2_windows_dpapi::rewrap_legacy_to_dpapi(&encoded)
                .map_err(|e| format!("Failed to migrate key ref '{model_id}' to DPAPI: {e}"))?;

            sqlx::query("UPDATE api_keys SET encrypted_key = ?, updated_at = ? WHERE model_id = ?")
                .bind(&rewrapped)
                .bind(chrono::Utc::now().to_rfc3339())
                .bind(&model_id)
                .execute(pool)
                .await
                .map_err(|e| format!("Failed to persist DPAPI migration for '{model_id}': {e}"))?;

            migrated += 1;
        }

        Ok(migrated)
    }
}

// ── Private helpers ──────────────────────────────────────────────────────────

/// Try to store the key in the OS credential vault.
/// Windows PasswordVault (keyring v3) accepts writes in a non-packaged .exe but
/// the credentials disappear after process exit — reads always fail on the next
/// launch. Skip vault on Windows entirely; use the DPAPI SQLite path instead.
fn try_store_in_vault(_model_id: &str, _raw_key: &str) -> bool {
    #[cfg(windows)]
    return false;

    #[cfg(not(windows))]
    {
        let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, _model_id) else {
            return false;
        };
        if entry.set_password(_raw_key).is_err() {
            return false;
        }
        // Verify the write is actually readable before trusting it
        matches!(entry.get_password(), Ok(ref v) if v == _raw_key)
    }
}

async fn store_vault_marker(model_id: &str, raw_key: &str) -> Result<(), String> {
    let pool = get_pool()?;
    let hint = key_hint(raw_key);
    let now = chrono::Utc::now().to_rfc3339();
    let key_id = uuid::Uuid::new_v4().to_string();

    sqlx::query(
        "INSERT INTO api_keys (id, model_id, encrypted_key, key_hint, created_at, updated_at)
         VALUES (?, ?, '__vault__', ?, ?, ?)
         ON CONFLICT(model_id) DO UPDATE SET
           encrypted_key = '__vault__',
           key_hint      = excluded.key_hint,
           updated_at    = excluded.updated_at",
    )
    .bind(&key_id)
    .bind(model_id)
    .bind(&hint)
    .bind(&now)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| format!("Failed to store vault marker: {e}"))?;

    mark_key_store_has_contained_keys();
    Ok(())
}

async fn store_key_encrypted(model_id: &str, raw_key: &str) -> Result<(), String> {
    let pool = get_pool()?;
    let ciphertext = encrypt_key_for_storage(raw_key)?;
    let hint = key_hint(raw_key);
    let now = chrono::Utc::now().to_rfc3339();
    let key_id = uuid::Uuid::new_v4().to_string();

    sqlx::query(
        "INSERT INTO api_keys (id, model_id, encrypted_key, key_hint, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(model_id) DO UPDATE SET
           encrypted_key = excluded.encrypted_key,
           key_hint      = excluded.key_hint,
           updated_at    = excluded.updated_at",
    )
    .bind(&key_id)
    .bind(model_id)
    .bind(&ciphertext)
    .bind(&hint)
    .bind(&now)
    .bind(&now)
    .execute(pool)
    .await
    .map_err(|e| format!("Failed to store encrypted key: {e}"))?;

    verify_stored_key_roundtrip(model_id, raw_key).await?;
    mark_key_store_has_contained_keys();
    Ok(())
}

async fn verify_stored_key_roundtrip(model_id: &str, raw_key: &str) -> Result<(), String> {
    let verified = retrieve_key(model_id).await.map_err(|e| {
        format!(
            "Key could not be verified after saving - security software may be blocking encrypted key storage. Detail: {e}"
        )
    })?;

    if verified == raw_key {
        Ok(())
    } else {
        Err(
            "Key could not be verified after saving - decrypted value did not match the submitted key. Security software may be interfering with encrypted key storage."
                .to_string(),
        )
    }
}

fn encrypt_key_for_storage(raw_key: &str) -> Result<String, String> {
    #[cfg(windows)]
    {
        crate::phase2_windows_dpapi::encode_key_for_storage(raw_key)
    }

    #[cfg(not(windows))]
    {
        encrypt_key(raw_key)
    }
}

fn decrypt_stored_key(encoded: &str) -> Result<String, String> {
    #[cfg(windows)]
    {
        match crate::phase2_windows_dpapi::decode_key_from_storage(encoded) {
            Ok(raw_key) => Ok(raw_key),
            Err(dpapi_error) => decrypt_key(encoded).map_err(|legacy_error| {
                format!(
                    "Stored key could not be decrypted as DPAPI or legacy AES: \
                     DPAPI error: {dpapi_error}; legacy error: {legacy_error}"
                )
            }),
        }
    }

    #[cfg(not(windows))]
    {
        decrypt_key(encoded)
    }
}

#[cfg(any(not(windows), test))]
fn encrypt_key(raw_key: &str) -> Result<String, String> {
    let salt_str = format!(
        "more-ai-{}",
        hostname::get()
            .map(|h| h.to_string_lossy().to_string())
            .unwrap_or_else(|_| "local".to_string())
    );
    let salt = SaltString::encode_b64(salt_str.as_bytes())
        .map_err(|e| format!("Salt encode failed: {e}"))?;

    let derived = Argon2::default()
        .hash_password(b"more-ai-key-derive", &salt)
        .map_err(|e| format!("Argon2 failed: {e}"))?;

    let hash_bytes = derived.hash.ok_or("No hash produced")?.as_bytes().to_vec();
    let key_bytes: [u8; 32] = hash_bytes[..32]
        .try_into()
        .map_err(|_| "Hash too short for AES-256 key")?;

    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key_bytes));
    let mut nonce_bytes = [0u8; 12];
    OsRng.fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from_slice(&nonce_bytes);

    let ciphertext = cipher
        .encrypt(nonce, raw_key.as_bytes())
        .map_err(|e| format!("Encryption failed: {e}"))?;

    let mut combined = nonce_bytes.to_vec();
    combined.extend_from_slice(&ciphertext);
    Ok(B64.encode(&combined))
}

/// Public wrapper for decrypt_key — used by Phase 2 DPAPI rewrap migration.
/// Performs legacy AES-256-GCM decryption with the hostname-derived key.
/// After Phase 2 migration, this function is only called during rewrapping;
/// all new keys use DPAPI on Windows and keyring vault on macOS/Linux.
pub fn decrypt_key_direct(encoded: &str) -> Result<String, String> {
    decrypt_key(encoded)
}

fn decrypt_key(encoded: &str) -> Result<String, String> {
    let combined = B64
        .decode(encoded)
        .map_err(|e| format!("Base64 decode failed: {e}"))?;

    if combined.len() < 12 {
        return Err("Stored key data is malformed".to_string());
    }

    let (nonce_bytes, ciphertext) = combined.split_at(12);
    let nonce = Nonce::from_slice(nonce_bytes);

    let salt_str = format!(
        "more-ai-{}",
        hostname::get()
            .map(|h| h.to_string_lossy().to_string())
            .unwrap_or_else(|_| "local".to_string())
    );
    let salt = SaltString::encode_b64(salt_str.as_bytes())
        .map_err(|e| format!("Salt encode failed: {e}"))?;

    let derived = Argon2::default()
        .hash_password(b"more-ai-key-derive", &salt)
        .map_err(|e| format!("Argon2 failed: {e}"))?;

    let hash_bytes = derived.hash.ok_or("No hash produced")?.as_bytes().to_vec();
    let key_bytes: [u8; 32] = hash_bytes[..32].try_into().map_err(|_| "Hash too short")?;

    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key_bytes));
    let plaintext = cipher
        .decrypt(nonce, ciphertext)
        .map_err(|_| "Decryption failed — key may be corrupted or machine has changed")?;

    String::from_utf8(plaintext).map_err(|e| format!("UTF-8 decode failed: {e}"))
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use sqlx::Row;

    #[tokio::test]
    async fn windows_storage_boundary_uses_dpapi_and_rewraps_legacy_aes() {
        let missing_pool_error = retrieve_key("missing-pool-before-init")
            .await
            .expect_err("missing pool should return a controlled error");
        assert!(missing_pool_error.contains("Keys database is unavailable"));
        let missing_health = key_store_health();
        assert!(!missing_health.available);
        assert_eq!(missing_health.status, "degraded");

        let pool = SqlitePool::connect("sqlite::memory:")
            .await
            .expect("in-memory keys database should open");
        sqlx::query(
            "CREATE TABLE api_keys (
                id TEXT PRIMARY KEY NOT NULL,
                model_id TEXT NOT NULL UNIQUE,
                encrypted_key TEXT NOT NULL,
                key_hint TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )",
        )
        .execute(&pool)
        .await
        .expect("api_keys table should be created");
        set_keys_pool(pool.clone());

        let new_model_id = "test-windows-dpapi-new-key";
        let new_raw_key = "sk-test-windows-dpapi-new-key-123456";
        store_key(new_model_id, new_raw_key)
            .await
            .expect("new Windows key should be stored");
        let new_encoded: String =
            sqlx::query("SELECT encrypted_key FROM api_keys WHERE model_id = ?")
                .bind(new_model_id)
                .fetch_one(&pool)
                .await
                .expect("new key record should exist")
                .try_get("encrypted_key")
                .expect("new key record should contain ciphertext");
        let new_envelope = B64
            .decode(&new_encoded)
            .expect("new key envelope should be base64");
        assert_eq!(
            new_envelope[0],
            crate::phase2_windows_dpapi::DPAPI_VERSION_BYTE
        );
        assert_eq!(retrieve_key(new_model_id).await.unwrap(), new_raw_key);
        assert_eq!(get_key_hint(new_model_id).await, key_hint(new_raw_key));

        let updated_raw_key = "sk-test-windows-dpapi-updated-key-999999";
        store_key(new_model_id, updated_raw_key)
            .await
            .expect("existing Windows key should update");
        assert_eq!(retrieve_key(new_model_id).await.unwrap(), updated_raw_key);
        assert_eq!(get_key_hint(new_model_id).await, key_hint(updated_raw_key));

        delete_key(new_model_id)
            .await
            .expect("delete should remove the key row");
        assert_eq!(retrieve_key(new_model_id).await.unwrap(), "");

        let legacy_model_id = "test-windows-dpapi-legacy-key";
        let legacy_raw_key = "sk-test-windows-aes-legacy-key-654321";
        let legacy_encoded =
            encrypt_key(legacy_raw_key).expect("legacy AES fixture should encrypt");
        let now = chrono::Utc::now().to_rfc3339();
        sqlx::query(
            "INSERT INTO api_keys (id, model_id, encrypted_key, key_hint, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(uuid::Uuid::new_v4().to_string())
        .bind(legacy_model_id)
        .bind(&legacy_encoded)
        .bind(key_hint(legacy_raw_key))
        .bind(&now)
        .bind(&now)
        .execute(&pool)
        .await
        .expect("legacy AES fixture should be inserted");

        assert_eq!(migrate_legacy_keys_to_dpapi().await.unwrap(), 1);
        let migrated_encoded: String =
            sqlx::query("SELECT encrypted_key FROM api_keys WHERE model_id = ?")
                .bind(legacy_model_id)
                .fetch_one(&pool)
                .await
                .expect("migrated key record should exist")
                .try_get("encrypted_key")
                .expect("migrated key record should contain ciphertext");
        let migrated_envelope = B64
            .decode(&migrated_encoded)
            .expect("migrated envelope should be base64");
        assert_eq!(
            migrated_envelope[0],
            crate::phase2_windows_dpapi::DPAPI_VERSION_BYTE
        );
        assert_eq!(retrieve_key(legacy_model_id).await.unwrap(), legacy_raw_key);

        store_key("test-windows-clear-one", "sk-test-windows-clear-one-111111")
            .await
            .expect("first clear fixture should store");
        store_key("test-windows-clear-two", "sk-test-windows-clear-two-222222")
            .await
            .expect("second clear fixture should store");
        let deleted = clear_all_keys().await.expect("clear all should succeed");
        assert!(deleted >= 3);
        assert_eq!(retrieve_key(legacy_model_id).await.unwrap(), "");
    }
}
