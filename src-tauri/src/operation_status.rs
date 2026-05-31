// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! operation_status.rs — Shared SOP completion-state contract
//!
//! Every command that performs work MUST return one of these states.
//! Forbidden: returning `Completed` when the underlying work did not occur.
//! Forbidden: writing analytics, history, or artifact rows for Simulated or Unavailable states.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OperationStatus {
    /// Real work completed and required outputs were verified.
    Completed,
    /// Work failed. Pair with a human-readable reason and recovery action.
    Failed,
    /// A cancellation token stopped the work before completion.
    Cancelled,
    /// Required implementation, provider, model, or dependency is unavailable.
    Unavailable,
    /// Real reduced-capability work completed; limitation is visible to the user.
    Degraded,
    /// Synthetic output intentionally produced in an explicit demo mode only.
    Demo,
    /// An artifact exists but has not passed required validation.
    Unverified,
    /// A plan step intentionally performs no work. Must not increment success counts.
    Skipped,
}

impl OperationStatus {
    /// Terminal states: no further state transitions are valid after these.
    pub fn is_terminal(&self) -> bool {
        matches!(
            self,
            Self::Completed | Self::Failed | Self::Cancelled | Self::Unavailable
        )
    }

    /// States that may write analytics rows (routing, history, provenance, audit).
    /// Simulated, demo, stub, and unavailable states must NOT write real analytics.
    pub fn may_write_analytics(&self) -> bool {
        matches!(self, Self::Completed | Self::Degraded | Self::Failed)
    }

    /// States that may expose a downloadable artifact path to the frontend.
    /// Unverified and demo artifacts must NOT be passed to production export.
    pub fn may_expose_artifact(&self) -> bool {
        matches!(self, Self::Completed | Self::Degraded)
    }

    /// States that require a visible UI badge so the user knows what happened.
    pub fn requires_ui_badge(&self) -> bool {
        matches!(
            self,
            Self::Failed
                | Self::Cancelled
                | Self::Unavailable
                | Self::Degraded
                | Self::Demo
                | Self::Unverified
                | Self::Skipped
        )
    }
}

/// Wrapper returned by any operation that must comply with the SOP contract.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OperationResult {
    pub status: OperationStatus,
    /// Human-readable message. Required for Failed and Unavailable.
    pub message: String,
    /// Recovery action shown to the user. Optional for non-Completed states.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recovery: Option<String>,
    /// Verified artifact path. Only set when status is Completed or Degraded
    /// and the file has been verified to exist and be non-empty.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artifact_path: Option<String>,
}

impl OperationResult {
    pub fn completed(message: impl Into<String>) -> Self {
        Self {
            status: OperationStatus::Completed,
            message: message.into(),
            recovery: None,
            artifact_path: None,
        }
    }

    pub fn completed_with_artifact(message: impl Into<String>, path: impl Into<String>) -> Self {
        Self {
            status: OperationStatus::Completed,
            message: message.into(),
            recovery: None,
            artifact_path: Some(path.into()),
        }
    }

    pub fn unavailable(message: impl Into<String>, recovery: impl Into<String>) -> Self {
        Self {
            status: OperationStatus::Unavailable,
            message: message.into(),
            recovery: Some(recovery.into()),
            artifact_path: None,
        }
    }

    pub fn failed(message: impl Into<String>) -> Self {
        Self {
            status: OperationStatus::Failed,
            message: message.into(),
            recovery: None,
            artifact_path: None,
        }
    }

    pub fn skipped(message: impl Into<String>) -> Self {
        Self {
            status: OperationStatus::Skipped,
            message: message.into(),
            recovery: None,
            artifact_path: None,
        }
    }

    pub fn demo(message: impl Into<String>) -> Self {
        Self {
            status: OperationStatus::Demo,
            message: message.into(),
            recovery: None,
            artifact_path: None,
        }
    }

    pub fn cancelled(message: impl Into<String>) -> Self {
        Self {
            status: OperationStatus::Cancelled,
            message: message.into(),
            recovery: None,
            artifact_path: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn terminal_states_are_correct() {
        assert!(OperationStatus::Completed.is_terminal());
        assert!(OperationStatus::Failed.is_terminal());
        assert!(OperationStatus::Cancelled.is_terminal());
        assert!(OperationStatus::Unavailable.is_terminal());
        assert!(!OperationStatus::Degraded.is_terminal());
        assert!(!OperationStatus::Demo.is_terminal());
        assert!(!OperationStatus::Unverified.is_terminal());
        assert!(!OperationStatus::Skipped.is_terminal());
    }

    #[test]
    fn only_real_work_may_write_analytics() {
        assert!(OperationStatus::Completed.may_write_analytics());
        assert!(OperationStatus::Degraded.may_write_analytics());
        assert!(OperationStatus::Failed.may_write_analytics());
        assert!(!OperationStatus::Demo.may_write_analytics());
        assert!(!OperationStatus::Unavailable.may_write_analytics());
        assert!(!OperationStatus::Skipped.may_write_analytics());
        assert!(!OperationStatus::Unverified.may_write_analytics());
        assert!(!OperationStatus::Cancelled.may_write_analytics());
    }

    #[test]
    fn only_verified_artifacts_may_be_exposed() {
        assert!(OperationStatus::Completed.may_expose_artifact());
        assert!(OperationStatus::Degraded.may_expose_artifact());
        assert!(!OperationStatus::Demo.may_expose_artifact());
        assert!(!OperationStatus::Unverified.may_expose_artifact());
        assert!(!OperationStatus::Failed.may_expose_artifact());
        assert!(!OperationStatus::Unavailable.may_expose_artifact());
    }

    #[test]
    fn non_success_states_require_ui_badge() {
        assert!(!OperationStatus::Completed.requires_ui_badge());
        assert!(OperationStatus::Failed.requires_ui_badge());
        assert!(OperationStatus::Cancelled.requires_ui_badge());
        assert!(OperationStatus::Unavailable.requires_ui_badge());
        assert!(OperationStatus::Degraded.requires_ui_badge());
        assert!(OperationStatus::Demo.requires_ui_badge());
        assert!(OperationStatus::Unverified.requires_ui_badge());
        assert!(OperationStatus::Skipped.requires_ui_badge());
    }

    #[test]
    fn serializes_to_snake_case() {
        let s = serde_json::to_string(&OperationStatus::Unavailable).unwrap();
        assert_eq!(s, "\"unavailable\"");
        let s = serde_json::to_string(&OperationStatus::Completed).unwrap();
        assert_eq!(s, "\"completed\"");
    }

    #[test]
    fn unavailable_result_has_recovery() {
        let r = OperationResult::unavailable("not wired", "wire it");
        assert_eq!(r.status, OperationStatus::Unavailable);
        assert!(r.recovery.is_some());
        assert!(r.artifact_path.is_none());
    }

    #[test]
    fn demo_result_may_not_write_analytics() {
        let r = OperationResult::demo("synthetic");
        assert!(!r.status.may_write_analytics());
        assert!(!r.status.may_expose_artifact());
    }
}
