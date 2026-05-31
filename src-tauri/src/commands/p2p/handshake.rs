// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! handshake.rs — ECDSA mutual auth and ECDH key exchange

use p256::ecdh::EphemeralSecret;
use p256::ecdsa::{signature::Signer, signature::Verifier, Signature, SigningKey, VerifyingKey};
use p256::PublicKey;
use rand::rngs::OsRng;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
pub enum HandshakeMessage {
    Msg1 {
        public_key: String, // hex encoded
        nonce: String,      // hex encoded
        timestamp: String,
    },
    Msg2 {
        public_key: String,
        nonce: String,
        sig_over_msg1: String, // hex encoded signature
    },
    Msg3 {
        sig_over_msg2: String,
        ephemeral_ecdh_public_key: String, // hex encoded
    },
}

pub struct HandshakeState {
    pub own_nonce: [u8; 32],
    pub peer_nonce: Option<[u8; 32]>,
    pub peer_public_key: Option<VerifyingKey>,
    pub ephemeral_secret: Option<EphemeralSecret>,
    pub verified: bool,
}

impl HandshakeState {
    pub fn new() -> Self {
        let mut nonce = [0u8; 32];
        rand::RngCore::fill_bytes(&mut OsRng, &mut nonce);
        Self {
            own_nonce: nonce,
            peer_nonce: None,
            peer_public_key: None,
            ephemeral_secret: None,
            verified: false,
        }
    }

    pub fn generate_msg1(&self, pub_key_hex: String) -> HandshakeMessage {
        HandshakeMessage::Msg1 {
            public_key: pub_key_hex,
            nonce: hex::encode(self.own_nonce),
            timestamp: chrono::Utc::now().to_rfc3339(),
        }
    }

    pub fn generate_msg2(
        &mut self,
        peer_pub_hex: &str,
        peer_nonce_hex: &str,
        own_pub_hex: String,
        signing_key: &SigningKey,
    ) -> Result<HandshakeMessage, String> {
        let peer_pub_bytes = hex::decode(peer_pub_hex).map_err(|e| e.to_string())?;
        let peer_pub = VerifyingKey::from_sec1_bytes(&peer_pub_bytes).map_err(|e| e.to_string())?;
        self.peer_public_key = Some(peer_pub);

        let mut peer_nonce = [0u8; 32];
        let p_n_bytes = hex::decode(peer_nonce_hex).map_err(|e| e.to_string())?;
        peer_nonce.copy_from_slice(&p_n_bytes[..32]);
        self.peer_nonce = Some(peer_nonce);

        // Sign peer's nonce
        let sig: Signature = signing_key.sign(&peer_nonce);

        Ok(HandshakeMessage::Msg2 {
            public_key: own_pub_hex,
            nonce: hex::encode(self.own_nonce),
            sig_over_msg1: hex::encode(sig.to_bytes()),
        })
    }

    pub fn generate_msg3(
        &mut self,
        peer_pub_hex: &str,
        peer_nonce_hex: &str,
        peer_sig_hex: &str,
        signing_key: &SigningKey,
    ) -> Result<(HandshakeMessage, PublicKey), String> {
        // Verify Msg2
        let peer_pub_bytes = hex::decode(peer_pub_hex).map_err(|e| e.to_string())?;
        let peer_pub = VerifyingKey::from_sec1_bytes(&peer_pub_bytes).map_err(|e| e.to_string())?;
        self.peer_public_key = Some(peer_pub);

        let sig_bytes = hex::decode(peer_sig_hex).map_err(|e| e.to_string())?;
        let sig = Signature::from_bytes(sig_bytes.as_slice().into()).map_err(|e| e.to_string())?;

        peer_pub
            .verify(&self.own_nonce, &sig)
            .map_err(|e| e.to_string())?;

        // Generate ECDH key
        let secret = EphemeralSecret::random(&mut OsRng);
        let public = PublicKey::from(&secret);

        let mut peer_nonce = [0u8; 32];
        let p_n_bytes = hex::decode(peer_nonce_hex).map_err(|e| e.to_string())?;
        peer_nonce.copy_from_slice(&p_n_bytes[..32]);
        self.peer_nonce = Some(peer_nonce);

        // Sign peer's nonce and the ephemeral public key to bind them
        let mut data_to_sign = peer_nonce.to_vec();
        data_to_sign.extend_from_slice(&public.to_sec1_bytes());
        let msg3_sig: Signature = signing_key.sign(&data_to_sign);

        self.ephemeral_secret = Some(secret);

        Ok((
            HandshakeMessage::Msg3 {
                sig_over_msg2: hex::encode(msg3_sig.to_bytes()),
                ephemeral_ecdh_public_key: hex::encode(public.to_sec1_bytes()),
            },
            public,
        ))
    }

    pub fn finalize_handshake(
        &mut self,
        peer_sig_hex: &str,
        peer_ecdh_pub_hex: &str,
    ) -> Result<Vec<u8>, String> {
        let peer_pub = self.peer_public_key.as_ref().ok_or("No peer public key")?;
        let own_nonce = self.own_nonce;

        let ecdh_pub_bytes = hex::decode(peer_ecdh_pub_hex).map_err(|e| e.to_string())?;
        let peer_ecdh_pub =
            PublicKey::from_sec1_bytes(&ecdh_pub_bytes).map_err(|e| e.to_string())?;

        let sig_bytes = hex::decode(peer_sig_hex).map_err(|e| e.to_string())?;
        let sig = Signature::from_bytes(sig_bytes.as_slice().into()).map_err(|e| e.to_string())?;

        // Verify binding signature
        let mut data_to_sign = own_nonce.to_vec();
        data_to_sign.extend_from_slice(&peer_ecdh_pub.to_sec1_bytes());
        peer_pub
            .verify(&data_to_sign, &sig)
            .map_err(|e| e.to_string())?;

        // Derive shared secret
        let ecdh_secret = self.ephemeral_secret.take().ok_or("No ephemeral secret")?;
        let shared_secret = ecdh_secret.diffie_hellman(&peer_ecdh_pub);

        self.verified = true;
        Ok(shared_secret.raw_secret_bytes().to_vec())
    }
}
