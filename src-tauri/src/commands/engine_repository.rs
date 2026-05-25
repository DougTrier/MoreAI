// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! engine_repository.rs — Repository layer for `execute_prompt`
//!
//! ARCH-002: Abstracts every DB read and write that `execute_prompt` performs
//! after the pre-flight gate behind the `PromptRepository` trait.
//!
//! This decouples the execution engine from SQLite:
//!   • Enables unit testing without a live database
//!   • Provides the prerequisite for `execute_prompt_headless` (ARCH-002-E)
//!   • Makes the execution pipeline stages explicit and observable
//!
//! **`SqlitePromptRepository`** is the production implementation backed by
//! `sqlx::SqlitePool`. It is the only implementation used today; the trait
//! exists to allow headless / MCP callers in the future.

use async_trait::async_trait;
use sqlx::SqlitePool;

// ── Model row ─────────────────────────────────────────────────────────────────

/// All columns fetched from the `models` table for a single inference run.
/// Matches the SELECT in `execute_prompt`'s model-fetch loop exactly.
#[derive(Debug, Clone)]
pub struct ModelRow {
    pub id:                       String,
    pub display_name:             String,
    pub provider_type:            String,
    pub endpoint_url:             String,
    pub api_key_ref:              String,
    pub model_name:               String,
    pub source_class:             String,
    pub cert_fingerprint:         Option<String>,
    pub health_status:            Option<String>,
    pub cost_tier:                String,
    pub shareable:                i64,
    pub effective_context_tokens: Option<i64>,
    pub max_context_tokens:       Option<i64>,
    pub context_safety_margin_pct: Option<f64>,
    pub input_cost_per_mtok:      Option<f64>,
    pub output_cost_per_mtok:     Option<f64>,
}

// ── Input structs ──────────────────────────────────────────────────────────────

/// All data needed to INSERT a new row into `sessions`.
pub struct CreateSessionInput<'a> {
    pub session_id:          &'a str,
    pub prompt:              &'a str,
    pub selected_models_json: &'a str,
    pub context_files_json:  &'a str,
    pub initial_status:      &'a str,
    pub created_at:          &'a str,
    pub governance_hash:     &'a str,
    pub governance_files_json: &'a str,
    pub boundary_decision:   &'a str,
    pub conversation_id:     Option<&'a str>,
}

/// All data needed to INSERT a row into `execution_metrics`.
pub struct MetricsInput<'a> {
    pub metric_id:         &'a str,
    pub session_id:        &'a str,
    pub model_id:          &'a str,
    pub source_class:      &'a str,
    pub start_ts:          &'a str,
    pub initial_status:    &'a str,
    pub input_bytes:       i64,
    pub context_bytes:     i64,
    pub token_estimate_in: i64,
    pub governance_hash:   &'a str,
    pub boundary_decision: &'a str,
    pub cost_tier:         &'a str,
    pub shareable:         i64,
    pub trust_decision:    &'a str,
}

/// Data needed for the periodic (in-stream) flush of `session_responses`.
pub struct FlushResponseInput<'a> {
    pub response_id:      &'a str,
    pub content:          &'a str,
    pub chunks_received:  i64,
}

/// Data needed for the final UPDATE of `session_responses` on `AdapterEvent::Done`.
pub struct FinalizeResponseInput<'a> {
    pub response_id:      &'a str,
    pub content:          &'a str,
    pub chunks_received:  i64,
    pub status:           &'a str,
    pub completed_at:     &'a str,
    pub input_tokens:     i64,
    pub output_tokens:    i64,
    /// Always computed (0.0 for free providers) — never nullable here.
    pub actual_cost_usd:  f64,
    pub model_id:         &'a str,
}

/// Data needed for the UPDATE of `execution_metrics` on `AdapterEvent::Done`.
pub struct FinalizeMetricsInput<'a> {
    pub session_id:      &'a str,
    pub model_id:        &'a str,
    pub end_ts:          &'a str,
    pub latency_ms:      i64,
    pub output_bytes:    i64,
    pub tokens_out:      i64,
    pub tokens_in:       i64,
}

// ── Trait ─────────────────────────────────────────────────────────────────────

#[async_trait]
pub trait PromptRepository: Send + Sync {

    // ── Reads ──────────────────────────────────────────────────────────────────

    /// Fetch a model row by UUID. Returns `None` if the model doesn't exist.
    async fn fetch_model(&self, id: &str) -> Result<Option<ModelRow>, String>;

    /// Return the next turn number for a conversation (`MAX(turn) + 1`).
    async fn fetch_swarm_turn_number(&self, conversation_id: &str) -> Result<i64, String>;

    // ── Writes — pre-flight setup ──────────────────────────────────────────────

    /// INSERT a new session row.
    async fn create_session(&self, input: &CreateSessionInput<'_>) -> Result<(), String>;

    /// INSERT a user message into `swarm_messages`.
    async fn write_swarm_user_message(
        &self,
        conversation_id: &str,
        turn:            i64,
        prompt:          &str,
    ) -> Result<(), String>;

    /// INSERT a row into `execution_metrics` for one model run.
    async fn write_execution_metrics(&self, input: &MetricsInput<'_>) -> Result<(), String>;

    // ── Writes — receiver task (per-chunk / Done) ──────────────────────────────

    /// UPDATE `session_responses` with the current accumulated text (periodic flush).
    async fn flush_response(&self, input: &FlushResponseInput<'_>) -> Result<(), String>;

    /// UPDATE `session_responses` with the final content + status on Done.
    async fn finalize_response(&self, input: &FinalizeResponseInput<'_>) -> Result<(), String>;

    /// UPDATE the session cost aggregate and `last_activity_at`.
    async fn update_session_cost(&self, session_id: &str, end_ts: &str) -> Result<(), String>;

    /// INSERT an assistant response into `swarm_messages`.
    async fn write_swarm_assistant_message(
        &self,
        conversation_id: &str,
        turn:            i64,
        model_label:     &str,
        content:         &str,
        token_est:       i64,
    ) -> Result<(), String>;

    /// UPDATE `execution_metrics` at the end of a successful run.
    async fn finalize_metrics(&self, input: &FinalizeMetricsInput<'_>) -> Result<(), String>;

    /// Check whether all models for a session have reached a terminal state;
    /// if so, stamp `sessions.status` as `complete` / `partial` / `error`.
    /// Returns `true` if the session was finalized on this call.
    async fn finalize_session_if_complete(
        &self,
        session_id: &str,
        end_ts:     &str,
    ) -> Result<bool, String>;

    /// Stamp `sessions.first_pass` and `session_state` when `correction_count = 0`.
    async fn update_session_first_pass(&self, session_id: &str) -> Result<(), String>;
}

// ── SqlitePromptRepository ────────────────────────────────────────────────────

/// Production implementation of `PromptRepository` backed by `sqlx::SqlitePool`.
pub struct SqlitePromptRepository {
    pub pool: SqlitePool,
}

#[async_trait]
impl PromptRepository for SqlitePromptRepository {

    // ── Reads ──────────────────────────────────────────────────────────────────

    async fn fetch_model(&self, id: &str) -> Result<Option<ModelRow>, String> {
        let row = sqlx::query!(
            "SELECT id, display_name, provider_type, endpoint_url, api_key_ref, model_name,
                    source_class, cert_fingerprint, health_status, cost_tier, shareable,
                    effective_context_tokens, max_context_tokens, context_safety_margin_pct,
                    input_cost_per_mtok, output_cost_per_mtok
               FROM models WHERE id = ?",
            id
        )
        .fetch_optional(&self.pool)
        .await
        .map_err(|e| format!("fetch_model DB error: {e}"))?;

        Ok(row.map(|m| ModelRow {
            id:                        m.id,
            display_name:              m.display_name,
            provider_type:             m.provider_type,
            endpoint_url:              m.endpoint_url,
            api_key_ref:               m.api_key_ref,
            model_name:                m.model_name,
            source_class:              m.source_class,
            cert_fingerprint:          m.cert_fingerprint,
            health_status:             m.health_status,
            cost_tier:                 m.cost_tier,
            shareable:                 m.shareable,
            effective_context_tokens:  m.effective_context_tokens,
            max_context_tokens:        m.max_context_tokens,
            context_safety_margin_pct: m.context_safety_margin_pct,
            input_cost_per_mtok:       m.input_cost_per_mtok,
            output_cost_per_mtok:      m.output_cost_per_mtok,
        }))
    }

    async fn fetch_swarm_turn_number(&self, conversation_id: &str) -> Result<i64, String> {
        let turn: i64 = sqlx::query_scalar::<_, i64>(
            "SELECT COALESCE(MAX(turn), -1) + 1 FROM swarm_messages WHERE conversation_id = ?"
        )
        .bind(conversation_id)
        .fetch_one(&self.pool)
        .await
        .unwrap_or(0);
        Ok(turn)
    }

    // ── Writes — pre-flight setup ──────────────────────────────────────────────

    async fn create_session(&self, input: &CreateSessionInput<'_>) -> Result<(), String> {
        sqlx::query(
            "INSERT INTO sessions \
             (id, prompt, selected_models, context_files, status, created_at, \
              governance_hash, governance_files, boundary_decision, conversation_id) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
        )
        .bind(input.session_id)
        .bind(input.prompt)
        .bind(input.selected_models_json)
        .bind(input.context_files_json)
        .bind(input.initial_status)
        .bind(input.created_at)
        .bind(input.governance_hash)
        .bind(input.governance_files_json)
        .bind(input.boundary_decision)
        .bind(input.conversation_id)
        .execute(&self.pool)
        .await
        .map_err(|e| format!("create_session: {e}"))?;
        Ok(())
    }

    async fn write_swarm_user_message(
        &self,
        conversation_id: &str,
        turn:            i64,
        prompt:          &str,
    ) -> Result<(), String> {
        let _ = sqlx::query(
            "INSERT INTO swarm_messages \
             (conversation_id, turn, model_label, role, content) \
             VALUES (?, ?, 'user', 'user', ?)"
        )
        .bind(conversation_id)
        .bind(turn)
        .bind(prompt)
        .execute(&self.pool)
        .await;
        Ok(())
    }

    async fn write_execution_metrics(&self, input: &MetricsInput<'_>) -> Result<(), String> {
        let _ = sqlx::query!(
            "INSERT INTO execution_metrics \
             (id, session_id, model_id, source_class, start_ts, status, \
              input_bytes, context_bytes, token_estimate_in, governance_hash, \
              boundary_decision, cost_tier, shareable, trust_decision) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            input.metric_id,
            input.session_id,
            input.model_id,
            input.source_class,
            input.start_ts,
            input.initial_status,
            input.input_bytes,
            input.context_bytes,
            input.token_estimate_in,
            input.governance_hash,
            input.boundary_decision,
            input.cost_tier,
            input.shareable,
            input.trust_decision,
        )
        .execute(&self.pool)
        .await;
        Ok(())
    }

    // ── Writes — receiver task ─────────────────────────────────────────────────

    async fn flush_response(&self, input: &FlushResponseInput<'_>) -> Result<(), String> {
        let _ = sqlx::query!(
            "UPDATE session_responses \
             SET content = ?, chunks_received = ? \
             WHERE id = ?",
            input.content,
            input.chunks_received,
            input.response_id,
        )
        .execute(&self.pool)
        .await;
        Ok(())
    }

    async fn finalize_response(&self, input: &FinalizeResponseInput<'_>) -> Result<(), String> {
        let cost = input.actual_cost_usd;
        let _ = sqlx::query!(
            "UPDATE session_responses \
             SET content = ?, chunks_received = ?, status = ?, completed_at = ?, \
                 input_tokens = ?, output_tokens = ?, actual_cost_usd = ?, model_id = ? \
             WHERE id = ?",
            input.content,
            input.chunks_received,
            input.status,
            input.completed_at,
            input.input_tokens,
            input.output_tokens,
            cost,
            input.model_id,
            input.response_id,
        )
        .execute(&self.pool)
        .await;
        Ok(())
    }

    async fn update_session_cost(&self, session_id: &str, end_ts: &str) -> Result<(), String> {
        let _ = sqlx::query(
            "UPDATE sessions \
             SET session_cost_usd = ( \
                 SELECT COALESCE(SUM(actual_cost_usd), 0.0) \
                 FROM session_responses \
                 WHERE session_id = sessions.id \
             ), \
                 last_activity_at = ? \
             WHERE id = ?"
        )
        .bind(end_ts)
        .bind(session_id)
        .execute(&self.pool)
        .await;
        Ok(())
    }

    async fn write_swarm_assistant_message(
        &self,
        conversation_id: &str,
        turn:            i64,
        model_label:     &str,
        content:         &str,
        token_est:       i64,
    ) -> Result<(), String> {
        let _ = sqlx::query(
            "INSERT INTO swarm_messages \
             (conversation_id, turn, model_label, role, content, token_est) \
             VALUES (?, ?, ?, 'assistant', ?, ?)"
        )
        .bind(conversation_id)
        .bind(turn)
        .bind(model_label)
        .bind(content)
        .bind(token_est)
        .execute(&self.pool)
        .await;
        Ok(())
    }

    async fn finalize_metrics(&self, input: &FinalizeMetricsInput<'_>) -> Result<(), String> {
        let _ = sqlx::query!(
            "UPDATE execution_metrics \
             SET end_ts = ?, latency_ms = ?, status = 'success', output_bytes = ?, \
                 token_estimate_out = ?, \
                 token_estimate_in = CASE WHEN ? > 0 THEN ? ELSE token_estimate_in END \
             WHERE session_id = ? AND model_id = ?",
            input.end_ts,
            input.latency_ms,
            input.output_bytes,
            input.tokens_out,
            input.tokens_in,
            input.tokens_in,
            input.session_id,
            input.model_id,
        )
        .execute(&self.pool)
        .await;
        Ok(())
    }

    async fn finalize_session_if_complete(
        &self,
        session_id: &str,
        end_ts:     &str,
    ) -> Result<bool, String> {
        let total: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM execution_metrics WHERE session_id = ?"
        )
        .bind(session_id)
        .fetch_one(&self.pool)
        .await
        .unwrap_or(0);

        let done: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM session_responses \
             WHERE session_id = ? AND status IN ('complete','error','cancelled')"
        )
        .bind(session_id)
        .fetch_one(&self.pool)
        .await
        .unwrap_or(0);

        if total <= 0 || done < total {
            return Ok(false);
        }

        let errors: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM session_responses WHERE session_id = ? AND status = 'error'"
        )
        .bind(session_id)
        .fetch_one(&self.pool)
        .await
        .unwrap_or(0);

        let final_sess = if errors == 0 {
            "complete"
        } else if errors < total {
            "partial"
        } else {
            "error"
        };

        let _ = sqlx::query(
            "UPDATE sessions SET status = ?, completed_at = ? WHERE id = ?"
        )
        .bind(final_sess)
        .bind(end_ts)
        .bind(session_id)
        .execute(&self.pool)
        .await;

        Ok(true)
    }

    async fn update_session_first_pass(&self, session_id: &str) -> Result<(), String> {
        let _ = sqlx::query(
            "UPDATE sessions \
             SET first_pass = CASE WHEN correction_count = 0 THEN 1 ELSE 0 END, \
                 session_state = CASE WHEN correction_count = 0 THEN 'soft_closed' ELSE session_state END \
             WHERE id = ? AND first_pass IS NULL"
        )
        .bind(session_id)
        .execute(&self.pool)
        .await;
        Ok(())
    }
}
