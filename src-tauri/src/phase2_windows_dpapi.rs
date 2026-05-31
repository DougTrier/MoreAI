// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// Phase 2: Windows DPAPI Key Protection — Codex API Standards Remediation
// ========================================================================
// Replaces the hostname-derived AES-256-GCM fallback (API-CRIT-003) with
// Windows DPAPI user-bound protection via raw Win32 FFI.
//
// On Windows: Uses CryptProtectData / CryptUnprotectData via extern FFI.
// On non-Windows: Returns errors (these platforms use keyring vault).

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use serde::{Deserialize, Serialize};

pub const CURRENT_ENVELOPE_VERSION: u8 = 2;
pub const LEGACY_VERSION_BYTE: u8 = 1;
pub const DPAPI_VERSION_BYTE: u8 = 2;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EncryptionEnvelope {
    pub version: u8,
    pub algorithm: String,
    pub created_at: String,
    pub migrated_from_version: Option<u8>,
}

// ── Win32 DPAPI FFI bindings ─────────────────────────────────────────

#[cfg(windows)]
mod win32_dpapi {
    use std::ffi::c_void;

    #[repr(C)]
    #[allow(non_snake_case)]
    pub struct DataBlob {
        pub cbData: u32,
        pub pbData: *mut u8,
    }

    // CRYPTPROTECT_UI_FORBIDDEN = 0x1
    pub const CRYPTPROTECT_UI_FORBIDDEN: u32 = 0x1;
    // CRYPTPROTECT_LOCAL_MACHINE = 0x4 (omitted for user-bound)

    extern "system" {
        pub fn CryptProtectData(
            pDataIn: *const DataBlob,
            szDataDescr: *const u16,
            pOptionalEntropy: *const DataBlob,
            pvReserved: *const c_void,
            pPromptStruct: *const c_void,
            dwFlags: u32,
            pDataOut: *mut DataBlob,
        ) -> i32;

        pub fn CryptUnprotectData(
            pDataIn: *const DataBlob,
            ppszDataDescr: *mut *mut u16,
            pOptionalEntropy: *const DataBlob,
            pvReserved: *const c_void,
            pPromptStruct: *const c_void,
            dwFlags: u32,
            pDataOut: *mut DataBlob,
        ) -> i32;
    }

    extern "system" {
        pub fn LocalFree(hMem: *mut c_void) -> *mut c_void;
    }

    /// Wrapper around CryptProtectData.
    pub fn protect(data: &[u8], description: &str, entropy: &[u8]) -> Result<Vec<u8>, String> {
        let desc_wide: Vec<u16> = description
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();

        #[allow(unused_mut)]
        let mut data_in = DataBlob {
            cbData: data.len() as u32,
            pbData: data.as_ptr() as *mut u8,
        };

        #[allow(unused_mut)]
        let mut entropy_blob = DataBlob {
            cbData: entropy.len() as u32,
            pbData: entropy.as_ptr() as *mut u8,
        };

        let mut data_out = DataBlob {
            cbData: 0,
            pbData: std::ptr::null_mut(),
        };

        let result = unsafe {
            CryptProtectData(
                &data_in as *const DataBlob,
                desc_wide.as_ptr(),
                if entropy.is_empty() {
                    std::ptr::null()
                } else {
                    &entropy_blob as *const DataBlob
                },
                std::ptr::null(),
                std::ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut data_out as *mut DataBlob,
            )
        };

        if result == 0 {
            return Err(format!(
                "CryptProtectData failed (error code: {})",
                std::io::Error::last_os_error()
            ));
        }

        let protected = unsafe {
            let slice = std::slice::from_raw_parts(data_out.pbData, data_out.cbData as usize);
            let result = slice.to_vec();
            LocalFree(data_out.pbData as *mut c_void);
            result
        };

        Ok(protected)
    }

    /// Wrapper around CryptUnprotectData.
    pub fn unprotect(data: &[u8], entropy: &[u8]) -> Result<Vec<u8>, String> {
        #[allow(unused_mut)]
        let mut data_in = DataBlob {
            cbData: data.len() as u32,
            pbData: data.as_ptr() as *mut u8,
        };

        #[allow(unused_mut)]
        let mut entropy_blob = DataBlob {
            cbData: entropy.len() as u32,
            pbData: entropy.as_ptr() as *mut u8,
        };

        let mut data_out = DataBlob {
            cbData: 0,
            pbData: std::ptr::null_mut(),
        };
        let mut _desc: *mut u16 = std::ptr::null_mut();

        let result = unsafe {
            CryptUnprotectData(
                &data_in as *const DataBlob,
                &mut _desc as *mut *mut u16,
                if entropy.is_empty() {
                    std::ptr::null()
                } else {
                    &entropy_blob as *const DataBlob
                },
                std::ptr::null(),
                std::ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut data_out as *mut DataBlob,
            )
        };

        if result == 0 {
            let err = std::io::Error::last_os_error();
            return Err(format!("CryptUnprotectData failed (error code: {}). Key may have been protected by a different user or machine.", err));
        }

        let unprotected = unsafe {
            let slice = std::slice::from_raw_parts(data_out.pbData, data_out.cbData as usize);
            let result = slice.to_vec();
            LocalFree(data_out.pbData as *mut c_void);
            if !_desc.is_null() {
                LocalFree(_desc as *mut c_void);
            }
            result
        };

        Ok(unprotected)
    }
}

// ── DPAPI encryption helpers ─────────────────────────────────────────

/// App-specific entropy for DPAPI binding.
const APP_ENTROPY: &[u8] = b"MoreAI_DPAPI_V2\0";

#[cfg(windows)]
pub fn dpapi_encrypt(raw_key: &[u8]) -> Result<Vec<u8>, String> {
    win32_dpapi::protect(raw_key, "More AI API Key", APP_ENTROPY)
}

#[cfg(windows)]
pub fn dpapi_decrypt(protected: &[u8]) -> Result<Vec<u8>, String> {
    win32_dpapi::unprotect(protected, APP_ENTROPY)
}

#[cfg(not(windows))]
pub fn dpapi_encrypt(_raw_key: &[u8]) -> Result<Vec<u8>, String> {
    Err("DPAPI is only available on Windows. Use the OS keyring vault instead.".to_string())
}

#[cfg(not(windows))]
pub fn dpapi_decrypt(_protected: &[u8]) -> Result<Vec<u8>, String> {
    Err("DPAPI is only available on Windows. Use the OS keyring vault for decryption.".to_string())
}

// ── Envelope helpers ─────────────────────────────────────────────────

pub fn wrap_key(raw_key: &[u8]) -> Result<Vec<u8>, String> {
    let mut envelope = Vec::new();
    envelope.push(DPAPI_VERSION_BYTE);
    let protected = dpapi_encrypt(raw_key)?;
    envelope.extend_from_slice(&protected);
    Ok(envelope)
}

pub fn unwrap_key(envelope_bytes: &[u8]) -> Result<Vec<u8>, String> {
    if envelope_bytes.is_empty() {
        return Err("Empty key envelope".to_string());
    }
    let version = envelope_bytes[0];
    let payload = &envelope_bytes[1..];
    match version {
        DPAPI_VERSION_BYTE => dpapi_decrypt(payload),
        LEGACY_VERSION_BYTE => {
            Err("Legacy v1 key — must be migrated via rewrap migration".to_string())
        }
        _ => Err(format!("Unknown key envelope version: {version}")),
    }
}

pub fn encode_key_for_storage(raw_key: &str) -> Result<String, String> {
    let wrapped = wrap_key(raw_key.as_bytes())?;
    Ok(B64.encode(&wrapped))
}

pub fn decode_key_from_storage(encoded: &str) -> Result<String, String> {
    let combined = B64
        .decode(encoded)
        .map_err(|e| format!("Base64 decode failed: {e}"))?;
    let raw = unwrap_key(&combined)?;
    String::from_utf8(raw).map_err(|e| format!("UTF-8 decode failed: {e}"))
}

pub fn rewrap_legacy_to_dpapi(legacy_encoded: &str) -> Result<String, String> {
    let raw_key = crate::key_store::decrypt_key_direct(legacy_encoded)?;
    if raw_key.is_empty() {
        return Err("Legacy key decrypted to empty string — possible corruption".to_string());
    }
    encode_key_for_storage(&raw_key)
}

pub fn verify_rewrap(original_raw: &str, new_encoded: &str) -> Result<bool, String> {
    let decrypted = decode_key_from_storage(new_encoded)?;
    Ok(decrypted == original_raw)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_envelope_version_byte() {
        let test_key = b"test-api-key-12345";
        let wrapped = wrap_key(test_key).expect("wrap_key should succeed");
        assert_eq!(wrapped[0], DPAPI_VERSION_BYTE);
    }

    #[test]
    fn test_encode_decode_roundtrip() {
        let original = "sk-test-roundtrip-key-abcdef123456";
        let encoded = encode_key_for_storage(original).expect("encode should succeed");
        let decoded = decode_key_from_storage(&encoded).expect("decode should succeed");
        assert_eq!(decoded, original);
    }

    #[test]
    fn test_empty_envelope_errors() {
        assert!(unwrap_key(&[]).is_err());
    }

    #[test]
    fn test_unknown_version_errors() {
        assert!(unwrap_key(&[0xFF, 0x00, 0x01]).is_err());
    }

    #[test]
    fn test_legacy_version_errors_with_guidance() {
        let err = unwrap_key(&[LEGACY_VERSION_BYTE, 0x00, 0x01]).unwrap_err();
        assert!(
            err.contains("migrat"),
            "Error must mention migration: {err}"
        );
    }

    #[test]
    fn test_encoded_is_base64() {
        let encoded = encode_key_for_storage("test-key").expect("encode should succeed");
        assert!(B64.decode(&encoded).is_ok());
    }

    #[test]
    fn test_verify_rewrap_match() {
        let original = "test-key-original";
        let encoded = encode_key_for_storage(original).expect("encode should succeed");
        assert!(verify_rewrap(original, &encoded).unwrap());
    }

    #[test]
    fn test_verify_rewrap_mismatch() {
        let encoded = encode_key_for_storage("test-key").expect("encode should succeed");
        assert!(!verify_rewrap("different", &encoded).unwrap());
    }
}
