// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! server_auth.rs — Random per-session token for local Python server auth (CAT-5-002)
//!
//! Each Python sidecar is launched with --token <HEX> and validates
//! that every incoming request carries the token in X-More-AI-Token header.
//! This prevents other local processes from calling our AI servers.

use std::sync::OnceLock;

static SESSION_TOKEN: OnceLock<String> = OnceLock::new();

/// Get (or generate) the session-scoped auth token used by all Python servers.
/// The same token is shared across all sidecars in a session.
pub fn get_session_token() -> &'static str {
    SESSION_TOKEN.get_or_init(|| {
        use rand::RngCore;
        let mut bytes = [0u8; 16];
        rand::rngs::OsRng.fill_bytes(&mut bytes);
        hex::encode(bytes)
    })
}

/// Build the Authorization header value for requests to Python servers.
pub fn auth_header() -> (reqwest::header::HeaderName, reqwest::header::HeaderValue) {
    (
        reqwest::header::HeaderName::from_static("x-more-ai-token"),
        reqwest::header::HeaderValue::from_str(get_session_token())
            .expect("token is valid ASCII"),
    )
}
