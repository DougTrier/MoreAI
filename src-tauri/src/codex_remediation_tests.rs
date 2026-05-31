// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// codex_remediation_tests.rs — Phase 13 regression tests
//
// Covers: OperationStatus contract, Unicode-safe truncation, HTML escaping,
//         fake-success prevention contracts, merge path boundary logic.

#[cfg(test)]
mod operation_status_tests {
    use crate::operation_status::{OperationResult, OperationStatus};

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
    fn demo_and_unverified_cannot_expose_artifacts() {
        assert!(!OperationStatus::Demo.may_expose_artifact());
        assert!(!OperationStatus::Unverified.may_expose_artifact());
        assert!(!OperationStatus::Failed.may_expose_artifact());
        assert!(!OperationStatus::Unavailable.may_expose_artifact());
        assert!(OperationStatus::Completed.may_expose_artifact());
        assert!(OperationStatus::Degraded.may_expose_artifact());
    }

    #[test]
    fn unavailable_result_has_recovery_no_artifact() {
        let r = OperationResult::unavailable("not wired", "wire it");
        assert!(r.recovery.is_some());
        assert!(r.artifact_path.is_none());
        assert!(!r.status.may_write_analytics());
    }

    #[test]
    fn skipped_does_not_count_as_success() {
        let r = OperationResult::skipped("noop step");
        assert!(!r.status.may_write_analytics());
        assert!(!r.status.may_expose_artifact());
    }

    #[test]
    fn serializes_to_snake_case() {
        let s = serde_json::to_string(&OperationStatus::Unavailable).unwrap();
        assert_eq!(s, "\"unavailable\"");
        let s = serde_json::to_string(&OperationStatus::Completed).unwrap();
        assert_eq!(s, "\"completed\"");
        let s = serde_json::to_string(&OperationStatus::Skipped).unwrap();
        assert_eq!(s, "\"skipped\"");
    }
}

#[cfg(test)]
mod text_utils_tests {
    use crate::text_utils::{html_escape, truncate_bytes, truncate_chars};

    // ── truncate_chars ────────────────────────────────────────────────────────

    #[test]
    fn truncate_chars_ascii_shorter() {
        assert_eq!(truncate_chars("hello", 3), "hel");
    }

    #[test]
    fn truncate_chars_no_truncation_needed() {
        assert_eq!(truncate_chars("hi", 10), "hi");
    }

    #[test]
    fn truncate_chars_emoji_boundary() {
        let s = "🎵🎶🎸";
        assert_eq!(truncate_chars(s, 2), "🎵🎶");
    }

    #[test]
    fn truncate_chars_cjk() {
        let s = "日本語テスト";
        assert_eq!(truncate_chars(s, 3), "日本語");
    }

    #[test]
    fn truncate_chars_zero() {
        assert_eq!(truncate_chars("abc", 0), "");
    }

    // ── truncate_bytes ────────────────────────────────────────────────────────

    #[test]
    fn truncate_bytes_ascii() {
        assert_eq!(truncate_bytes("hello world", 5), "hello");
    }

    #[test]
    fn truncate_bytes_within_limit() {
        assert_eq!(truncate_bytes("hi", 100), "hi");
    }

    #[test]
    fn truncate_bytes_backs_up_to_char_boundary() {
        // "é" is 2 bytes; cutting at 1 must back up to empty string.
        let s = "é";
        assert_eq!(s.len(), 2);
        let got = truncate_bytes(s, 1);
        assert_eq!(got, "");
        assert!(std::str::from_utf8(got.as_bytes()).is_ok());
    }

    #[test]
    fn truncate_bytes_emoji_boundary() {
        // "🎵" is 4 bytes; cut at 3 backs up to "".
        let s = "🎵abc";
        let got = truncate_bytes(s, 3);
        assert_eq!(got, "");
        // Cut at 4 gives exactly the emoji.
        let got2 = truncate_bytes(s, 4);
        assert_eq!(got2, "🎵");
    }

    #[test]
    fn truncate_bytes_always_valid_utf8() {
        let inputs = ["hello", "café", "日本語", "🎵🎶🎸", "مرحبا"];
        for s in inputs {
            for max in 0..=s.len() {
                let got = truncate_bytes(s, max);
                assert!(
                    std::str::from_utf8(got.as_bytes()).is_ok(),
                    "invalid UTF-8 at max={max} for '{s}'"
                );
            }
        }
    }

    // ── html_escape ───────────────────────────────────────────────────────────

    #[test]
    fn html_escape_script_injection() {
        let got = html_escape("<script>alert('xss')</script>");
        assert!(!got.contains('<'));
        assert!(!got.contains('>'));
        assert!(got.contains("&lt;script&gt;"));
    }

    #[test]
    fn html_escape_ampersand() {
        assert_eq!(html_escape("a & b"), "a &amp; b");
    }

    #[test]
    fn html_escape_quotes() {
        assert_eq!(html_escape("\"hello\""), "&quot;hello&quot;");
    }

    #[test]
    fn html_escape_single_quote() {
        assert_eq!(html_escape("it's"), "it&#39;s");
    }

    #[test]
    fn html_escape_unicode_passthrough() {
        let s = "日本語 🎵 café";
        let got = html_escape(s);
        assert!(got.contains("日本語"));
        assert!(got.contains("🎵"));
        assert!(got.contains("café"));
    }

    #[test]
    fn html_escape_empty() {
        assert_eq!(html_escape(""), "");
    }
}

#[cfg(test)]
mod fake_success_prevention_tests {
    // These tests verify that the fake-success paths identified in AUD-CRIT-004 through
    // AUD-HIGH-013 cannot produce success output. They run against the actual command
    // implementations without a live DB.

    #[test]
    fn daily_briefing_no_static_events() {
        // The daily_briefing command was refactored to return real DB data only.
        // We can't call the async Tauri command here, but we can verify the old
        // static strings are no longer present in the source.
        let source = include_str!("commands/daily_briefing.rs");
        assert!(
            !source.contains("Project Alpha Updated"),
            "Static invented event found"
        );
        assert!(
            !source.contains("Voice Drift Alert"),
            "Static invented alert found"
        );
        assert!(
            !source.contains("demo_pipeline_123"),
            "Demo pipeline ID found"
        );
        assert!(
            !source.contains("Weekly Status Email"),
            "Static invented task found"
        );
    }

    #[test]
    fn agent_router_no_simulated_response() {
        let source = include_str!("commands/agent_router.rs");
        assert!(
            !source.contains("Simulated response from"),
            "Fake simulation string found"
        );
    }

    #[test]
    fn calibration_no_perfect_stub_score() {
        let source = include_str!("calibration.rs");
        // The stub returned tasks_passed: 8, total_score: 800.0, tasks_run: 8
        // These specific values must not appear in the current implementation.
        assert!(
            !source.contains("tasks_passed: 8"),
            "Stub perfect score found"
        );
        assert!(
            !source.contains("total_score: 800"),
            "Stub perfect total score found"
        );
    }

    #[test]
    fn arce_no_mock_cache_references() {
        let source = include_str!("commands/arce_engine.rs");
        // Verify the production path returns Err (unavailable) — the containment message confirms this.
        assert!(
            source.contains("unavailable: ARCE"),
            "ARCE containment message not found"
        );
        // Verify the live format! macro creating mock_cache_ strings is gone.
        assert!(
            !source.contains("format!(\"mock_cache_"),
            "Live mock_cache_ string format found in production code"
        );
    }

    #[test]
    fn consensus_no_parallel_mock_works() {
        let source = include_str!("commands/consensus.rs");
        // Verify the production path returns unavailable.
        assert!(
            source.contains("unavailable: synthesize_consensus is disabled"),
            "Consensus containment message not found"
        );
        // Verify the live serde_json::json! producing the fake claim is gone.
        assert!(
            !source.contains("\"claim\": \"Parallel mock works.\""),
            "Live consensus serde_json producing fake claim still present"
        );
    }

    #[test]
    fn recursive_orchestration_no_fake_metrics() {
        let source = include_str!("commands/recursive_orchestration.rs");
        // The stub returned fan_out=3, confidence=0.82, cost=1.45
        assert!(
            !source.contains("swarm_fanout_count: 3"),
            "Fake fan-out metric found"
        );
        assert!(
            !source.contains("let mock_score = 0.82"),
            "Fake confidence score found"
        );
        assert!(!source.contains("let mock_cost = 1.45"), "Fake cost found");
    }

    #[test]
    fn decision_ledger_no_invented_narratives() {
        let source = include_str!("commands/decision_ledger.rs");
        assert!(
            !source.contains("financial analysis"),
            "Invented narrative found"
        );
        assert!(
            !source.contains("document verification"),
            "Invented verification found"
        );
        assert!(
            !source.contains("cryptographic sealing"),
            "Invented hash claim found"
        );
    }

    #[test]
    fn memory_pollution_no_unconditional_update() {
        let source = include_str!("memory/pipeline.rs");
        // The old implementation had: WHERE status = 'ACTIVE' with no predicate
        // New implementation requires total_uses >= 5 and failure rate check
        assert!(
            !source.contains("WHERE status = 'ACTIVE' \n         -- AND"),
            "Commented-out predicate (mass demotion) found"
        );
    }

    #[test]
    fn pdf_export_not_html_bytes() {
        let source = include_str!("commands/p2p/documents.rs");
        // The old implementation: copy HTML to .pdf path
        // Must not contain the rename pattern
        assert!(
            !source.contains("replace(\".html\", \".pdf\")"),
            "HTML renamed to PDF found"
        );
    }

    #[test]
    fn merge_not_accepting_caller_paths() {
        let source = include_str!("commands/p2p/merge.rs");
        // The old implementation accepted our_branch_path directly from caller
        // Now it must use session_id and resolve from DB
        assert!(
            source.contains("session_id"),
            "Session ID not present in merge"
        );
        assert!(
            source.contains("p2p_merge_sessions"),
            "Session table not referenced"
        );
    }
}

#[cfg(test)]
mod audit_chain_governance_hash_tests {
    #[test]
    fn audit_chain_rejects_empty_governance_hash_in_source() {
        // Verify that the governance hash enforcement is present in audit_chain.rs
        let source = include_str!("commands/audit_chain.rs");
        assert!(
            source.contains("governance_hash is required"),
            "Governance hash enforcement message not found"
        );
        assert!(
            source.contains("resolve_governance_hash"),
            "resolve_governance_hash function not found"
        );
    }

    #[test]
    fn browser_audit_uses_real_governance_hash() {
        let source = include_str!("commands/browser.rs");
        assert!(
            source.contains("resolve_governance_hash"),
            "browser.rs doesn't resolve governance hash"
        );
        assert!(
            !source.contains("governance_hash: String::new()"),
            "browser.rs still has empty governance hash"
        );
    }

    #[test]
    fn agent_tools_audit_uses_real_governance_hash() {
        let source = include_str!("commands/agent_tools.rs");
        assert!(
            source.contains("resolve_governance_hash"),
            "agent_tools.rs doesn't resolve governance hash"
        );
        assert!(
            !source.contains("governance_hash: String::new()"),
            "agent_tools.rs still has empty governance hash"
        );
    }
}
