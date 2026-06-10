// e2e/mock-tauri.ts — Tauri IPC bridge for Playwright tests
declare global {
  interface Window {
    __TAURI_INTERNALS__: any;
    __TAURI_MOCK_LISTENERS__: any;
  }
}

export function mockTauriIPC() {
  window.__TAURI_INTERNALS__ = window.__TAURI_INTERNALS__ || {};
  window.__TAURI_MOCK_LISTENERS__ = {};
  window.__TAURI_INTERNALS__.transformCallback = function(cb: any) {
    const id = Math.floor(Math.random() * 1000000000);
    window.__TAURI_MOCK_LISTENERS__[id] = cb;
    return id;
  };
  window.__TAURI_INTERNALS__.convertFileSrc = function(filePath: string) {
    const raw = String(filePath ?? '');
    if (/^(https?:|data:|blob:)/i.test(raw)) return raw;
    return raw.replace(/\\/g, '/');
  };
  window.__TAURI_INTERNALS__.plugins = window.__TAURI_INTERNALS__.plugins || {};
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = window.__TAURI_EVENT_PLUGIN_INTERNALS__ || {};
  window.__TAURI_EVENT_PLUGIN_INTERNALS__.unregisterListener = function() {};
  const emitMockEvent = (event: string, payload: any) => {
    const listeners = window.__TAURI_MOCK_LISTENERS__[event];
    if (!listeners) return;
    const list = Array.isArray(listeners) ? listeners : [listeners];
    for (const handler of list) {
      if (typeof handler === 'function') handler({ event, payload });
    }
  };

  window.__TAURI_INTERNALS__.invoke = async function(cmd: string, args?: any) {
    switch (cmd) {
      // ── Models / Registry ──────────────────────────────────────────────────
      case 'list_models':
        return [
          { id: 'test-1', display_name: 'Test Bridge', provider_type: 'bridge', source_class: 'bridge_node', enabled: true, selection_status: 'selectable', model_name: 'bridge-1', endpoint_url: '', api_key_ref: '', key_hint: '', supports_streaming: true, cert_fingerprint: null, health_status: 'online', last_seen_at: null, last_latency_ms: null, cost_tier: 'free', shareable: false, max_context_tokens: null, supports_vision: false, pricing_url: null, input_cost_per_mtok: null, output_cost_per_mtok: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString() },
          { id: 'test-2', display_name: 'Local Llama', provider_type: 'local', source_class: 'local_llm', enabled: true, selection_status: 'selectable', model_name: 'llama-3', endpoint_url: '', api_key_ref: '', key_hint: '', supports_streaming: true, cert_fingerprint: null, health_status: 'online', last_seen_at: null, last_latency_ms: null, cost_tier: 'free', shareable: false, max_context_tokens: null, supports_vision: false, pricing_url: null, input_cost_per_mtok: null, output_cost_per_mtok: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString() },
        ];
      case 'get_model_intelligence':
        return [
          { model_id: 'test-1', model_name: 'Test Bridge', source_class: 'bridge_node', provider_type: 'bridge', capability_score: 95, cost_score: 10, latency_score: 95, context_score: 50, reliability_score: 90, performance_score: 80, locality_score: 100, avg_latency_ms: 100, tokens_per_sec: 50, success_rate: 100, cost_per_1k: 0, local_first: true, total_score: 95, health_status: 'online' },
          { model_id: 'test-2', model_name: 'Local Llama', source_class: 'local_llm', provider_type: 'local', capability_score: 80, cost_score: 100, latency_score: 60, context_score: 40, reliability_score: 95, performance_score: 70, locality_score: 100, avg_latency_ms: 200, tokens_per_sec: 30, success_rate: 98, cost_per_1k: 0, local_first: true, total_score: 80, health_status: 'online' },
        ];
      case 'get_model_trust_state':
        return {
          version: 1,
          default_policy: { risk_level: 'low', allowed_actions: ['suggest'], can_mark_tasks_complete: false, requires_verifier: false },
          source_class_policies: {},
          model_overrides: {},
        };
      case 'get_model_catalogue':
      case 'list_model_catalogue':
      case 'list_catalogue_models':
        return [];
      case 'create_model':
        return { id: `new-${Date.now()}`, display_name: args?.display_name ?? 'New Model', provider_type: args?.provider_type ?? 'openai', source_class: args?.source_class ?? 'online_api', enabled: true, selection_status: 'selectable', model_name: args?.model_name ?? 'gpt-4o', endpoint_url: args?.endpoint_url ?? '', api_key_ref: '', key_hint: '', supports_streaming: true, cert_fingerprint: null, health_status: null, last_seen_at: null, last_latency_ms: null, cost_tier: 'mid', shareable: false, max_context_tokens: null, supports_vision: false, pricing_url: null, input_cost_per_mtok: null, output_cost_per_mtok: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
      case 'update_model':
        return { id: args?.id ?? 'upd-1', display_name: args?.display_name ?? 'Updated Model', provider_type: args?.provider_type ?? 'openai', source_class: args?.source_class ?? 'online_api', enabled: true, selection_status: 'selectable', model_name: args?.model_name ?? 'gpt-4o', endpoint_url: args?.endpoint_url ?? '', api_key_ref: '', key_hint: '', supports_streaming: true, cert_fingerprint: null, health_status: null, last_seen_at: null, last_latency_ms: null, cost_tier: 'mid', shareable: false, max_context_tokens: null, supports_vision: false, pricing_url: null, input_cost_per_mtok: null, output_cost_per_mtok: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
      case 'delete_model':
      case 'remove_model':
        return null;
      case 'test_model_connection':
        return { valid_config: true, reachable: false, error: 'Mock: not connected' };

      // ── Chat / Sessions ────────────────────────────────────────────────────
      case 'list_sessions':
      case 'get_sessions':
      case 'list_conversations':
      case 'get_conversations':
        return [];
      case 'evaluate_boundaries':
        return { is_valid: true, errors: [], offending_files: [] };
      case 'execute_prompt':
        return { session_id: 'mock-session', stream_id: 'mock-stream' };
      case 'cancel_prompt':
        return null;
      case 'bee_get_response':
        return {
          response: 'Mock DugBee response. I can help with the current screen, navigation, weather, spelling, or setup.',
          intent: 'mock',
          confidence: 0.92,
          source: 'mock',
          navigate_to: null,
        };
      case 'get_negotiation_proposals':
      case 'list_pending_proposals':
        return [];
      case 'get_negotiation_preferences':
        return { max_rounds: 3, auto_accept_threshold: 0.9 };
      case 'bee_log_turn':
      case 'coe_log_turn':
        return null;
      case 'bee_get_history':
      case 'coe_get_session_history':
        return [];
      case 'bee_tts_port':
        return 7874;
      case 'bee_tts_auth_headers':
        return {};
      case 'start_bee_tts_server':
      case 'stop_bee_tts_server':
        return null;

      // ── Governance / Settings ──────────────────────────────────────────────
      case 'get_governance_state':
        return { path: '/mock/gov', exists: true, is_valid: true, files: [{ name: 'MoreAI Governance.md', path: '/mock/gov/MoreAI Governance.md', size: 1024, content: 'mock' }], total_size: 1024, hash: 'mock-hash', error_message: null };
      case 'assess_pre_execution_risk':
        return {
          id: 'mock-risk-assessment',
          overall_risk_score: 0.05,
          risk_level: 'low',
          factors: [],
          recommended_action: 'Proceed in mock environment.',
          estimated_cost_usd: 0,
          estimated_duration_secs: 0,
          assessed_at: new Date().toISOString(),
        };
      case 'is_onboarding_completed':
        return true;
      case 'set_onboarding_completed':
      case 'coe_set_enabled':
      case 'coe_set_active_tab':
      case 'coe_start_session':
      case 'coe_clear_session':
        return null;
      case 'get_autonomy_profile':
        return { profile: 'standard', time_box_minutes: 15, require_approval: false };
      case 'list_autonomy_profiles':
        return [];
      case 'get_performance_settings':
        return { max_concurrent_streams: 4, stream_buffer_ms: 50, gpu_layers: 0, context_length: 4096 };
      case 'get_service_status':
        return { ollama: false, music: false, voice: false };
      case 'get_key_hints':
        return {};
      case 'get_provider_key_hints':
        return [];
      case 'save_direct_provider_key':
      case 'clear_direct_provider_key':
        return null;
      case 'get_zombie_ports':
        return [];
      case 'check_ollama_running':
      case 'check_ollama_status':
        return false;
      case 'get_hf_token_hint':
        return '';

      // ── Metrics ────────────────────────────────────────────────────────────
      case 'get_metrics_dashboard':
        return { total_executions: 0, success_rate: 100.0, avg_latency_ms: 0, total_tokens_est: 0, executions_over_time: [], source_class_breakdown: [], latency_stats: { p50_ms: 0, p90_ms: 0, p99_ms: 0 }, top_models: [], status_breakdown: [], recent_executions: [], p2p_usage: [], recent_timeline: [] };
      case 'get_total_calibration_cost':
        return 0;
      case 'get_calibration_scores':
        return [];
      case 'get_resource_suggestions':
      case 'dismiss_suggestion':
        return null;
      case 'get_vram_detail':
      case 'list_gpu_adapters':
        return [];
      case 'get_gpu_preference':
        return 0;
      case 'get_concurrency_limits':
        return { local: 2, cloud: 4 };
      case 'get_vram_budget':
        return 12;
      case 'get_service_registry':
        return [];
      case 'get_job_queue':
        return [];

      // ── Bridge ─────────────────────────────────────────────────────────────
      case 'generate_bridge_invite':
        return `bridge://import?endpoint=${encodeURIComponent(args?.endpoint ?? '')}&fingerprint=mock&name=mock&token=mock`;
      case 'import_bridge_invite':
        return { id: 'mocked-bridge-1', display_name: 'Mocked Friend Bridge', provider_type: 'bridge', source_class: 'bridge', endpoint_url: 'https://mock.local:8443', model_name: 'local_llm', enabled: true, supports_streaming: true, key_hint: 'mock' };
      case 'revoke_bridge_pairing':
      case 'remove_bridge_node':
        return null;
      case 'list_bridge_nodes':
        return [];
      case 'get_local_bridge_status':
      case 'get_bridge_status':
        return { running: false, port: null, api_key: null, url: null, pid: null, enabled: false };
      case 'test_bridge_connection':
        return { reachable: false, version: null, latency_ms: 0, error: 'Mock: not connected' };
      case 'stop_local_bridge':
        return null;

      // ── Music ──────────────────────────────────────────────────────────────
      case 'get_music_service_config':
      case 'get_musicgen_config':
        return null;
      case 'list_sound_styles':
        return [];
      case 'list_loras':
        return [];
      case 'ensure_musicgen_server':
      case 'restart_music_server':
        return null;
      case 'check_model_cached':
        return false;

      // ── Voice ──────────────────────────────────────────────────────────────
      case 'list_voice_profiles':
      case 'list_trained_voice_models':
        return [];
      case 'get_voice_service_config':
        return null;
      case 'list_cached_vocal_models':
      case 'list_asset_packs':
      case 'list_pack_assets':
        return [];

      // ── Workflows / Pipelines ──────────────────────────────────────────────
      case 'list_workflows':
      case 'get_workflow_state':
      case 'get_worker_registry':
      case 'list_workflow_runs':
        return [];
      case 'list_pipeline_definitions':
      case 'list_pipeline_runs':
      case 'list_all_pipeline_runs':
      case 'list_app_executions':
        return [];

      // ── Skills ─────────────────────────────────────────────────────────────
      case 'list_skills':
      case 'get_skill_list':
        return [];

      // ── Orchestra / Swarm ──────────────────────────────────────────────────
      case 'get_orchestra_roles':
      case 'get_orchestra_runs':
      case 'get_orchestra_steps':
      case 'list_orchestra_runs':
        return [];
      case 'get_swarm_runs':
      case 'list_swarm_runs':
      case 'list_swarm_presets':
        return [];
      case 'check_local_swarm_config':
        return { available: false, model: null };

      // ── Scheduler ─────────────────────────────────────────────────────────
      case 'list_scheduled_jobs':
      case 'get_scheduled_jobs':
      case 'list_scheduled_runs':
        return [];
      case 'get_scheduler_state':
        return [];

      // ── Execution Intelligence ─────────────────────────────────────────────
      case 'list_execution_runs':
      case 'get_execution_runs':
      case 'list_execution_profiles':
      case 'get_provenance_tree':
      case 'get_run_steps':
      case 'list_simulation_reports':
      case 'list_security_reports':
      case 'list_reasoning_patterns':
      case 'list_skill_runs':
        return [];

      // ── Unified Agent ──────────────────────────────────────────────────────
      case 'list_intent_plans':
      case 'get_intent_plans':
      case 'get_intent_log':
      case 'get_model_suggestions':
      case 'get_ai_digest':
        return [];
      case 'list_shared_assets':
        return [];

      // ── Knowledge / Translation / Growth ──────────────────────────────────
      case 'list_knowledge_collections':
      case 'get_knowledge_collections':
        return [];
      case 'get_translation_state':
      case 'list_translation_packs':
      case 'list_available_packs':
      case 'list_installed_packs':
      case 'get_translation_history':
        return [];
      case 'list_growth_campaigns':
      case 'get_social_accounts':
      case 'get_social_posts':
      case 'get_style_profiles':
        return [];

      // ── External Apps / Multi-App ──────────────────────────────────────────
      case 'list_external_apps':
      case 'get_external_apps':
        return [];

      // ── MCP ────────────────────────────────────────────────────────────────
      case 'list_mcp_connections':
      case 'get_mcp_connections':
      case 'list_mcp_tools':
        return [];

      // ── Email Reputation ───────────────────────────────────────────────────
      case 'ensure_dmarc_server':
        return true;
      case 'list_domains':
        return [{ id: 'mock-dom-1', domain: 'example.com', active: true }];
      case 'get_domain_dashboard':
        return { health_score: 95, dmarc_pass_rate: 0.985, spf_alignment_rate: 0.991, dkim_alignment_rate: 0.988, policy_p: 'none', known_senders: 10, unknown_senders: 2, suspicious_senders: 1 };
      case 'get_domain_reports':
        return [{ id: 'rep-1', source_ip: '198.51.100.1', volume: 50, dmarc_pass: true, spf_pass: true, dkim_pass: true }];
      case 'get_domain_sources':
        return [{ id: 'src-1', source_ip: '198.51.100.1', is_authorized: true, vendor_name: 'Mock Vendor' }];
      case 'get_domain_alerts':
        return [{ id: 'alert-1', alert_type: 'New IP', message: 'Unknown IP seen', severity: 'warning' }];
      case 'get_domain_dns_history':
        return [{ id: 'hist-1', snapshot_at: '2026-05-01', dmarc_record: 'v=DMARC1; p=none;', spf_record: 'v=spf1 ~all' }];
      case 'check_domain_dns':
        return { dmarc_record: 'v=DMARC1; p=none;', spf_record: 'v=spf1 ~all', spf_lookup_depth: 2 };
      case 'list_domain_summaries':
        return [{ id: 'sum-1', remediation_plan: 'All good. Keep monitoring.' }];
      case 'generate_dns_recommendation':
        return 'v=DMARC1; p=quarantine; rua=mailto:test@example.com;';
      case 'add_domain':
        return 'd2';
      case 'remove_domain':
      case 'authorize_source':
      case 'seed_demo_data':
      case 'upload_rua_files':
      case 'generate_domain_summary':
        return null;
      case 'get_domain_records':
        return [];
      case 'get_domain_summaries':
        return [{ id: 'sum1', domain_id: args?.domainId ?? 'd1', ai_summary: 'All good. Keep monitoring.', period_start: '2026-04-01', period_end: '2026-04-30', created_at: new Date().toISOString() }];

      // ── OpenRouter ─────────────────────────────────────────────────────────
      case 'get_openrouter_state':
      case 'get_openrouter_key_hint':
        return null;
      case 'list_openrouter_models':
      case 'get_added_openrouter_models':
      case 'get_openrouter_catalog':
        return [];
      case 'list_local_ollama_models':
        return [];

      // ── Adversary ─────────────────────────────────────────────────────────
      case 'list_adversary_runs':
      case 'get_adversary_runs':
        return [];

      // ── Writing ────────────────────────────────────────────────────────────
      case 'list_writing_projects':
      case 'get_synthesis_templates':
        return [];
      case 'save_writing_document':
        return '/tmp/doc.md';

      // ── Hardware / Industrial ──────────────────────────────────────────────
      case 'list_detected_devices':
      case 'list_generated_drivers':
      case 'list_hardware_parts':
      case 'list_hardware_schemas':
      case 'list_protocol_adapters':
      case 'list_revival_sessions':
      case 'list_synthesized_apps':
        return [];

      // ── Social / Developer Context ─────────────────────────────────────────
      case 'list_project_context_versions':
      case 'list_users':
      case 'list_audit_entries':
      case 'get_sessions_by_state':
      case 'get_conversation_sessions':
      case 'get_session_responses':
        return [];

      // ── Provider Matrix (music only) ───────────────────────────────────────
      case 'list_provider_matrix':
        if (args?.studioId === 'music') return [
          { model_id: 'stable-audio-2', display_name: 'Stable Audio 2.0', provider: 'stability_audio', backend: 'hosted', capability: 'music-gen', status: 'verified', last_verified_at: '2026-05-05T00:00:00Z', pricing: { input: '0.09', output: null, unit: 'generation' }, quality_strengths: null, setup_required: false },
          { model_id: 'tts-1', display_name: 'TTS-1', provider: 'openai_tts', backend: 'hosted', capability: 'tts', status: 'verified', last_verified_at: '2026-05-05T00:00:00Z', pricing: { input: '0.015', output: null, unit: '1k_chars' }, quality_strengths: null, setup_required: false },
        ];
        return [];
      case 'get_setup_wizard':
        return {
          id: args?.provider ?? 'openai',
          display_name: args?.provider ?? 'OpenAI',
          homepage: 'https://example.com',
          pricing_page: 'https://example.com/pricing',
          pricing_verified_at: '2026-06-07',
          free_tier: 'Mock free tier',
          quality_strengths: 'Mock provider setup for deterministic E2E tests.',
          setup_steps: [
            { kind: 'external_link', title: 'Create or open account', url: 'https://example.com', note: 'Mock setup step.' },
            { kind: 'paste_token', title: 'Paste API key', field_label: 'API Key', field_placeholder: 'Paste test key', model_id: `${args?.provider ?? 'openai'}_global` },
            { kind: 'verify', title: 'Verify key', deep: false },
            { kind: 'done', title: 'Done' },
          ],
        };
      case 'verify_provider_key':
        return { provider: args?.provider ?? '', key_valid: true, models_total: 3, models_verified: 3, models_denied: 0, models_tier_required: 0, models_deprecated: 0, models_errored: 0, error_message: null };
      case 'store_key':
        return null;

      // ── Governance Pack ────────────────────────────────────────────────────
      case 'verify_governance':
        return {
          pack_version: '1.0.0',
          trust_posture: 'high',
          files: [
            { file_name: 'MoreAI Governance.md', status: 'verified', user_opted_out: false, expected_hash: 'abc', actual_hash: 'abc', last_checked_at: new Date().toISOString() },
            { file_name: 'SECURITY.md',    status: 'verified', user_opted_out: false, expected_hash: 'abc', actual_hash: 'abc', last_checked_at: new Date().toISOString() },
            { file_name: 'STANDARDS.md',   status: 'verified', user_opted_out: false, expected_hash: 'abc', actual_hash: 'abc', last_checked_at: new Date().toISOString() },
            { file_name: 'DETERMINISM.md', status: 'verified', user_opted_out: false, expected_hash: 'abc', actual_hash: 'abc', last_checked_at: new Date().toISOString() },
            { file_name: 'GATES.md',       status: 'verified', user_opted_out: false, expected_hash: 'abc', actual_hash: 'abc', last_checked_at: new Date().toISOString() },
            { file_name: 'LICENSING.md',   status: 'verified', user_opted_out: false, expected_hash: 'abc', actual_hash: 'abc', last_checked_at: new Date().toISOString() },
            { file_name: 'PRIVACY.md',     status: 'verified', user_opted_out: false, expected_hash: 'abc', actual_hash: 'abc', last_checked_at: new Date().toISOString() },
            { file_name: 'INCIDENT.md',    status: 'verified', user_opted_out: false, expected_hash: 'abc', actual_hash: 'abc', last_checked_at: new Date().toISOString() },
          ],
          last_checked_at: new Date().toISOString(),
        };
      case 'get_governance_audit':
        return [];
      case 'get_trust_posture':
        return 'high';
      case 'get_governance_folder_path':
        return 'C:\\Users\\MockUser\\.more_ai';
      case 'open_governance_folder':
      case 'restore_governance_to_default':
      case 'restore_governance_file':
      case 'opt_out_governance_file':
        return null;

      // ── Folder watcher + clean mode ────────────────────────────────────────
      case 'list_folder_watchers':
        return [];
      case 'list_watcher_logs':
        return [];
      case 'get_clean_mode_config':
        return { enabled: false, hide_branding: false, minimal_ui: false };

      // ── Copilot ────────────────────────────────────────────────────────────
      case 'copilot_is_available':
        return false;
      case 'execute_copilot_single_turn':
        return { content: 'Mock copilot response', finish_reason: 'stop' };

      // ── Object-returning commands with sensible defaults ───────────────────
      case 'get_knowledge_stats':
        return { file_count: 0, word_count: 0, last_indexed_at: null };
      case 'get_active_project_context':
        return null;
      case 'get_audit_stats':
        return { total: 0, passed: 0, failed: 0 };
      case 'get_quality_gate_config':
        return { enabled: false, min_score: 0.7 };
      case 'get_sharing_policy':
        return { mode: 'local' };
      case 'get_simulation_preference':
        return { auto_simulate: false };
      case 'get_user_progression':
        return { level: 1, xp: 0 };
      case 'get_recommended_stack':
        return { models: [] };
      case 'get_pipeline_definition':
      case 'get_workflow_run':
      case 'get_swarm_run':
      case 'get_security_report':
      case 'get_device_profile':
        return null;
      case 'get_confidence_score':
        return 0;
      case 'get_extract_progress':
      case 'get_train_progress':
      case 'get_training_progress':
        return null;
      case 'diff_workflow_runs':
        return { added: [], removed: [], changed: [] };
      case 'ingest_document':
        return null;

      // ── Proactive / Connector ──────────────────────────────────────────────
      case 'emit_proactive_suggestion':
        return null;
      case 'check_all_ports':
        return [];
      case 'get_pending_proposals':
        return [];

      // ── Daily Briefing ─────────────────────────────────────────────────────
      case 'get_journal_entries':
        return [];
      case 'list_briefing_history':
        return [];

      // â”€â”€ DugBee / Talk-To Header â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
      case 'dugbee_get_talk_to_list':
        return [
          { id: 'dugbee_local', label: 'DugBee Local TTS', group: 'builtin', icon: '🐝', requires_key: false, status: 'ready' },
          { id: 'openai_api', label: 'OpenAI - gpt-5.5', group: 'api', icon: '🤖', requires_key: true, status: 'ready' },
          { id: 'bitnet', label: 'BitNet Reception Desk', group: 'local', icon: '⚡', requires_key: false, status: 'ready' },
        ];
      case 'dugbee_brain_get_state':
        return { active_brain_id: 'bitnet', active_brain_label: 'BitNet Reception Desk', session_active: true, auto_escalate: true, threshold: 0.65 };
      case 'dugbee_brain_release_session':
      case 'dugbee_brain_set_default':
      case 'dugbee_brain_set_auto_escalate':
      case 'dugbee_start_local_brain':
        return null;
      case 'dugbee_ping_brain':
        return true;

      // ── Projects ───────────────────────────────────────────────────────────
      case 'list_projects':
        return [];

      // ── Content Pipeline ───────────────────────────────────────────────────
      case 'get_content_pipelines':
        return [];

      // ── File system ───────────────────────────────────────────────────────
      case 'read_dir':
        return [
          { name: 'src', path: `${args?.workspacePath ?? 'G:\\More AI by Trier OS'}\\src`, is_dir: true, size: null },
          { name: 'package.json', path: `${args?.workspacePath ?? 'G:\\More AI by Trier OS'}\\package.json`, is_dir: false, size: 2048 },
        ];
      case 'read_file_content':
        return 'export const phase15Mock = true;\n';
      case 'write_file_content':
      case 'delete_file':
      case 'rename_file':
        return null;
      case 'list_workspace_tree':
        return 'src/\npackage.json\n';
      case 'auto_start_lsp':
      case 'index_workspace':
      case 'set_approved_orchestrate_workspace':
      case 'create_philosophy_template':
      case 'add_to_workspace':
        return null;
      case 'execute_agent_loop': {
        const input = args?.input ?? {};
        const modelId = String(input.model_id ?? '');
        const prompt = String(input.prompt ?? '');
        if (modelId && !['test-1', 'test-2'].includes(modelId)) {
          throw new Error(`model not found: ${modelId}`);
        }
        if (input.allow_write && /c:\\windows\\|windows\\evil\.exe/i.test(prompt)) {
          throw new Error('Rejected by workspace scope boundary.');
        }
        const sessionId = args?.input?.session_id ?? 'agent_mock';
        setTimeout(() => emitMockEvent('agent:text_chunk', {
          session_id: sessionId,
          text: 'Mock agent started and is waiting for a safe checkpoint. ',
        }), 50);
        if (!String(args?.input?.prompt ?? '').includes('[phase15 hold]')) {
          setTimeout(() => emitMockEvent('agent:done', {
            session_id: sessionId,
            tool_calls_made: 0,
            turns_made: 1,
            total_input_tokens: 20,
            total_output_tokens: 12,
          }), 150);
        }
        return null;
      }
      case 'cancel_agent_loop':
      case 'inject_agent_message':
        return null;
      case 'get_model_domain_profile':
      case 'get_project_personality':
      case 'get_latest_retrospective':
      case 'get_active_project_context':
        return null;
      case 'get_sync_history':
      case 'get_working_memory':
      case 'list_long_term_lessons':
      case 'list_peer_messages':
        return [];
      case 'check_pending_outcomes':
        return null;
      case 'webview_get_status':
        return { current_url: '', title: 'AI WebView Home', is_loading: false, is_https: false, permission_ceiling: 'read_only', control_state: 'user_control', browser_window_created: false };
      case 'webview_get_page_text':
        return { url: 'https://example.com', title: 'Example', text: 'Example visible page text for COE inspection.', word_count: 8 };
      case 'webview_execute_script':
        return 'ok';
      case 'webview_navigate':
      case 'webview_go_back':
      case 'webview_go_forward':
      case 'webview_reload':
        return { current_url: args?.url ?? 'https://example.com', title: 'Example', is_loading: false, is_https: true, permission_ceiling: 'read_only', control_state: 'user_control', browser_window_created: true };
      case 'chat_music_server':
        return '[Verse 1]\nMock lyric line one\nMock lyric line two';
      case 'generate_lyrics_music_server':
        return '[Verse 1]\nMock generated lyrics';
      case 'generate_music':
        return { mp3: 'mock.mp3', wav: null, score: 0.9 };
      case 'get_generation_log':
        return '';
      case 'list_model_offerings':
      case 'list_provider_accounts':
      case 'list_routes':
      case 'list_vendors':
        return [];
      case 'plugin:dialog|open':
        return '/mock/folder';
      case 'plugin:fs|read_file':
        return new Uint8Array(0);

      // ── Event system ──────────────────────────────────────────────────────
      case 'plugin:event|listen':
        window.__TAURI_MOCK_LISTENERS__[args?.event] = window.__TAURI_MOCK_LISTENERS__[args?.event] || [];
        window.__TAURI_MOCK_LISTENERS__[args?.event].push(window.__TAURI_MOCK_LISTENERS__[args?.handler]);
        return 1;
      case 'plugin:event|unlisten':
        return null;

      // ── Catch-all: throw so component .catch() handlers activate ──────────
      default:
        throw new Error(`mock: unhandled invoke command '${cmd}'`);
    }
  };

  window.__TAURI_INTERNALS__.listen = async function(event: string, handler: any) {
    window.__TAURI_MOCK_LISTENERS__[event] = window.__TAURI_MOCK_LISTENERS__[event] || [];
    window.__TAURI_MOCK_LISTENERS__[event].push(handler);
    return async function() {};
  };

  setInterval(function() {
    const listeners = window.__TAURI_MOCK_LISTENERS__['telemetry:update'];
    if (listeners) {
      listeners.forEach(function(h: any) {
        if (typeof h === 'function') h({
          payload: {
            cpu_usage: 45.0, cpu_temp: null,
            memory_used_mb: 500, memory_total_mb: 16000,
            gpu_vram_kb: null, gpu_temperature: null,
            active_streams: 0, model_throughputs: [],
            recommendations: ['High CPU usage detected. Consider pausing background apps.'],
          },
        });
      });
    }
  }, 1000);
}
