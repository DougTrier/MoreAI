// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! encryption.rs — Session encryption and key derivation

use aes_gcm::aead::{Aead, KeyInit, OsRng};
use aes_gcm::{Aes256Gcm, Key, Nonce};
use hkdf::Hkdf;
use rand::RngCore;
use sha2::Sha256;

pub struct SessionCrypto {
    aes_key: Key<Aes256Gcm>,
}

impl SessionCrypto {
    pub fn new(shared_secret: &[u8]) -> Self {
        let hk = Hkdf::<Sha256>::new(None, shared_secret);
        let mut okm = [0u8; 32];
        // Binding string ensures keys are domain-separated
        hk.expand(b"more-ai-p2p-session-key", &mut okm)
            .expect("HKDF expand failed");
        Self {
            aes_key: *Key::<Aes256Gcm>::from_slice(&okm),
        }
    }

    pub fn encrypt(&self, plaintext: &[u8]) -> Result<Vec<u8>, String> {
        let cipher = Aes256Gcm::new(&self.aes_key);
        let mut nonce_bytes = [0u8; 12];
        OsRng.fill_bytes(&mut nonce_bytes);
        let nonce = Nonce::from_slice(&nonce_bytes);

        let ciphertext = cipher
            .encrypt(nonce, plaintext)
            .map_err(|e| format!("Encryption failed: {}", e))?;

        let mut combined = nonce_bytes.to_vec();
        combined.extend_from_slice(&ciphertext);
        Ok(combined)
    }

    pub fn decrypt(&self, ciphertext: &[u8]) -> Result<Vec<u8>, String> {
        if ciphertext.len() < 12 {
            return Err("Invalid ciphertext length".to_string());
        }
        let cipher = Aes256Gcm::new(&self.aes_key);
        let (nonce_bytes, payload) = ciphertext.split_at(12);
        let nonce = Nonce::from_slice(nonce_bytes);

        cipher
            .decrypt(nonce, payload)
            .map_err(|e| format!("Decryption failed: {}", e))
    }
}
