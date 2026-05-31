// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! test_adapter.rs — Internal Streaming Test Adapter
//! ===================================================
//! Simulates token-by-token streaming without hitting real APIs.
//! Crucial for verifying the parallel execution engine and React UI.
//! occasionally injects delays and errors if the prompt asks for it.

use super::{AdapterEvent, ModelAdapter};
use async_trait::async_trait;
use rand::Rng;
use tokio::sync::mpsc::Sender;
use tokio::time::{sleep, Duration};

pub struct TestAdapter;

#[async_trait]
impl ModelAdapter for TestAdapter {
    async fn stream_prompt(
        &self,
        _session_id: String,
        _model_id: String,
        prompt: String,
        _system_prompt: Option<String>,
        _history: Option<Vec<(String, String)>>,
        _images: Option<Vec<super::ImageAttachment>>,
        _api_key: Option<String>,
        _endpoint_url: String,
        model_name: String,
        _cert_fingerprint: Option<String>,
        _max_tokens: Option<u32>,
        cancel_token: tokio_util::sync::CancellationToken,
        tx: Sender<AdapterEvent>,
    ) -> Result<(), String> {
        let is_error_test = prompt.to_lowercase().contains("trigger error")
            || model_name.to_lowercase().contains("error");
        let is_delay_test = prompt.to_lowercase().contains("trigger delay")
            || model_name.to_lowercase().contains("delay");

        let sys_info = _system_prompt
            .map(|s| format!("Governance Active ({} bytes)", s.len()))
            .unwrap_or_else(|| "No Governance".to_string());

        let response_text = format!(
            "Hello! I am a simulated response from {model_name} (TestAdapter).\n\
             System: [{sys_info}]\n\
             You asked: \"{prompt}\"\n\
             Here are some fake streaming tokens to test the UI and engine parallel execution."
        );

        let words: Vec<&str> = response_text.split_whitespace().collect();
        for (i, word) in words.iter().enumerate() {
            // Check cancellation
            if cancel_token.is_cancelled() {
                return Err("Cancelled by user".to_string());
            }

            // Simulate network delay per token
            let delay_ms = {
                let mut rng = rand::thread_rng();
                if is_delay_test && i == words.len() / 2 {
                    2000 // Artificial 2s hang mid-stream
                } else {
                    rng.gen_range(20..80)
                }
            };
            sleep(Duration::from_millis(delay_ms)).await;

            // Check cancellation again after sleep
            if cancel_token.is_cancelled() {
                return Err("Cancelled by user".to_string());
            }

            // Inject artificial error mid-stream
            if is_error_test && i == words.len() / 2 {
                return Err("Artificial mid-stream error triggered for testing!".to_string());
            }

            let chunk_str = if i == 0 {
                word.to_string()
            } else {
                format!(" {}", word)
            };

            if tx.send(AdapterEvent::Chunk(chunk_str)).await.is_err() {
                return Err("Channel closed".to_string());
            }
        }

        // Final newline
        let _ = tx.send(AdapterEvent::Chunk("\n".to_string())).await;
        let _ = tx.send(AdapterEvent::Done).await;

        Ok(())
    }
}
