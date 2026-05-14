// e2e/mock-tauri.ts — comprehensive Tauri IPC mock for Playwright tests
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
  window.__TAURI_INTERNALS__.plugins = window.__TAURI_INTERNALS__.plugins || {};
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = window.__TAURI_EVENT_PLUGIN_INTERNALS__ || {};
  window.__TAURI_EVENT_PLUGIN_INTERNALS__.unregisterListener = function() {};

  window.__TAURI_INTERNALS__.invoke = async function(cmd: string, args?: any) {
    switch (cmd) {
      // ── Models / Registry ──────────────────────────────────────────────────
      case 'list_models':
        return [
          { id: 'test-1', display_name: 'Test Bridge', provider_type: 'bridge', source_class: 'bridge_node', enabled: true, model_name: 'bridge-1' },
          { id: 'test-2', display_name: 'Local Llama', provider_type: 'local', source_class: 'local_llm', enabled: true, model_name: 'llama-3' },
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
        return { id: `new-${Date.now()}`, display_name: args?.display_name ?? 'New Model', provider_type: args?.provider_type ?? 'openai', source_class: 'cloud', enabled: true, model_name: args?.model_name ?? 'gpt-4o' };
      case 'update_model':
        return { id: args?.id ?? 'upd-1', display_name: args?.display_name ?? 'Updated Model', provider_type: args?.provider_type ?? 'openai', source_class: 'cloud', enabled: true, model_name: args?.model_name ?? 'gpt-4o' };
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
      case 'get_negotiation_proposals':
      case 'list_pending_proposals':
        return [];
      case 'get_negotiation_preferences':
        return { max_rounds: 3, auto_accept_threshold: 0.9 };

      // ── Governance / Settings ──────────────────────────────────────────────
      case 'get_governance_state':
        return { path: '/mock/gov', exists: true, is_valid: true, files: [{ name: 'MoreAI Governance.md', path: '/mock/gov/MoreAI Governance.md', size: 1024, content: 'mock' }], total_size: 1024, hash: 'mock-hash', error_message: null };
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
      case 'get_zombie_ports':
        return [];
      case 'check_ollama_running':
      case 'check_ollama_status':
        return false;

      // ── Metrics ────────────────────────────────────────────────────────────
      case 'get_metrics_dashboard':
        return { total_executions: 0, success_rate: 100.0, avg_latency_ms: 0, total_tokens_est: 0, executions_over_time: [], source_class_breakdown: [], latency_stats: { p50_ms: 0, p90_ms: 0, p99_ms: 0 }, top_models: [], status_breakdown: [], recent_executions: [], p2p_usage: [], recent_timeline: [] };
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
        return 4;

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

      // ── Voice ──────────────────────────────────────────────────────────────
      case 'list_voice_profiles':
      case 'list_trained_voice_models':
        return [];
      case 'get_voice_service_config':
        return null;

      // ── 3D / Game / Avatar ─────────────────────────────────────────────────
      case 'get_threed_config':
      case 'get_game_config':
      case 'get_avatar_config':
        return null;

      case 'generate_threed': {
        const sid = args?.sessionId;
        const scenario = (window as any).__THREED_TEST_SCENARIO__ ?? 'success';
        if (scenario === 'slow') return null;
        setTimeout(() => {
          if (!sid) return;
          const ls = window.__TAURI_MOCK_LISTENERS__;
          if (scenario === 'error') {
            const eh = ls[`threed:error:${sid}`];
            if (eh) eh.forEach((h: any) => typeof h === 'function' && h({ payload: { error: 'Mock error: server unavailable' } }));
          } else if (scenario === 'needs_model') {
            const dh = ls[`threed:done:${sid}`];
            if (dh) dh.forEach((h: any) => typeof h === 'function' && h({ payload: { status: 'Done', step: 0, total: 100, needs_model: true, error: 'No 3D model installed' } }));
          } else {
            const ph = ls[`threed:progress:${sid}`];
            if (ph) ph.forEach((h: any) => typeof h === 'function' && h({ payload: { status: 'Generating mesh…', step: 50, total: 100 } }));
            setTimeout(() => {
              const dh = ls[`threed:done:${sid}`];
              if (dh) dh.forEach((h: any) => typeof h === 'function' && h({ payload: { status: 'Done', step: 100, total: 100, output_path: 'C:/mock/output/test_model.glb', model_used: 'Keyword Library', confidence: 0.85 } }));
            }, 200);
          }
        }, 300);
        return null;
      }

      case 'get_threed_assets':
        return [];

      case 'validate_threed_asset':
        return { score: 92, vertex_count: 1024, face_count: 512, warnings: [], passed: ['Mesh is valid', 'UVs present'] };

      case 'export_threed_asset':
        return null;

      case 'stop_threed_server':
      case 'restart_threed_server':
        return null;

      case 'install_neural_model': {
        setTimeout(() => {
          const handlers = window.__TAURI_MOCK_LISTENERS__['threed:install'];
          if (handlers) handlers.forEach((h: any) => typeof h === 'function' && h({ payload: { msg: 'Python packages installed. Use Step 2 to select your weights folder.' } }));
        }, 100);
        return null;
      }

      case 'install_neural_weights_from_folder': {
        const files = ['decoder.safetensors', 'clip_vit_b32.pt', 'category_embeddings.npy', 'category_map.json', 'model_manifest.json'];
        files.forEach((f, i) => {
          setTimeout(() => {
            const handlers = window.__TAURI_MOCK_LISTENERS__['threed:weight_install'];
            if (handlers) {
              handlers.forEach((h: any) => typeof h === 'function' && h({ payload: { file: f, status: 'copying', file_index: i + 1, file_total: 5 } }));
              setTimeout(() => {
                handlers.forEach((h: any) => typeof h === 'function' && h({ payload: { file: f, status: 'complete', file_index: i + 1, file_total: 5 } }));
              }, 50);
            }
          }, 100 + i * 120);
        });
        setTimeout(() => {
          const handlers = window.__TAURI_MOCK_LISTENERS__['threed:weight_install'];
          if (handlers) handlers.forEach((h: any) => typeof h === 'function' && h({ payload: { status: 'all_complete' } }));
        }, 100 + files.length * 120 + 100);
        return null;
      }

      case 'install_threed_package':
        return null;

      case 'generate_threed_views':
        return [];

      case 'plugin:dialog|open':
        return '/mock/weights/folder';

      case 'plugin:fs|read_file':
        return new Uint8Array(0);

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
        return [];

      // ── Scheduler ─────────────────────────────────────────────────────────
      case 'list_scheduled_jobs':
      case 'get_scheduled_jobs':
        return [];
      case 'list_scheduled_runs':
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
        return [];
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
        return {
          health_score: 95,
          dmarc_pass_rate: 0.985,
          spf_alignment_rate: 0.991,
          dkim_alignment_rate: 0.988,
          policy_p: 'none',
          known_senders: 10,
          unknown_senders: 2,
          suspicious_senders: 1,
        };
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

      // ── OpenRouter ─────────────────────────────────────────────────────────
      case 'get_openrouter_state':
      case 'get_openrouter_key_hint':
        return null;
      case 'list_openrouter_models':
        return [];

      // ── Adversary ─────────────────────────────────────────────────────────
      case 'list_adversary_runs':
      case 'get_adversary_runs':
        return [];

      // ── Writing ────────────────────────────────────────────────────────────
      case 'list_writing_projects':
      case 'get_synthesis_templates':
        return [];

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
      case 'get_job_queue':
      case 'get_service_registry':
      case 'get_conversation_sessions':
      case 'get_session_responses':
        return [];

      // ── Voice / 3D / Avatar ────────────────────────────────────────────────
      case 'list_cached_vocal_models':
      case 'list_asset_packs':
      case 'list_pack_assets':
        return [];

      // ── Scheduler ─────────────────────────────────────────────────────────
      case 'list_scheduled_runs':
      case 'get_scheduler_state':
        return [];

      // ── OpenRouter ─────────────────────────────────────────────────────────
      case 'get_added_openrouter_models':
      case 'get_openrouter_catalog':
      case 'list_local_ollama_models':
        return [];

      // ── Event system ──────────────────────────────────────────────────────
      case 'plugin:event|listen':
        window.__TAURI_MOCK_LISTENERS__[args?.event] = window.__TAURI_MOCK_LISTENERS__[args?.event] || [];
        window.__TAURI_MOCK_LISTENERS__[args?.event].push(window.__TAURI_MOCK_LISTENERS__[args?.handler]);
        return 1;
      case 'plugin:event|unlisten':
        return null;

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
        return null;
      case 'get_workflow_run':
        return null;
      case 'get_swarm_run':
        return null;
      case 'get_security_report':
        return null;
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

      // ── Proactive suggestion / agent side-effects ──────────────────────────
      case 'emit_proactive_suggestion':
        return null;

      // ── Connector / ports ──────────────────────────────────────────────────
      case 'check_all_ports':
        return [];

      // ── Negotiation / proposals ────────────────────────────────────────────
      case 'get_pending_proposals':
        return [];

      // ── Daily Briefing ─────────────────────────────────────────────────────
      case 'get_journal_entries':
        return [];
      case 'list_briefing_history':
        return [];

      // ── Projects ───────────────────────────────────────────────────────────
      case 'list_projects':
        return [];

      // ── Content Pipeline ───────────────────────────────────────────────────
      case 'get_content_pipelines':
        return [];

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
        return null;
      case 'restore_governance_to_default':
        return null;
      case 'restore_governance_file':
        return null;
      case 'opt_out_governance_file':
        return null;

      // ── Provider Matrix ────────────────────────────────────────────────────
      case 'list_provider_matrix': {
        const sid = args?.studioId ?? 'threed';
        if (sid === 'threed') return [
          { model_id: 'firtoz/trellis', display_name: 'TRELLIS', provider: 'replicate', backend: 'hosted', capability: 'text-to-3d', status: 'verified', last_verified_at: '2026-05-01T00:00:00Z', pricing: { input: '0.05', output: null, unit: 'generation' }, quality_strengths: 'High quality mesh output', setup_required: false },
          { model_id: 'firtoz/trellis', display_name: 'TRELLIS', provider: 'replicate', backend: 'hosted', capability: 'image-to-3d', status: 'verified', last_verified_at: '2026-05-01T00:00:00Z', pricing: { input: '0.05', output: null, unit: 'generation' }, quality_strengths: 'Image-conditioned 3D', setup_required: false },
          { model_id: 'stable-3d', display_name: 'Stable 3D', provider: 'stability', backend: 'hosted', capability: 'text-to-3d', status: 'untested', last_verified_at: null, pricing: { input: '0.04', output: null, unit: 'generation' }, quality_strengths: null, setup_required: true },
          { model_id: 'meshy-4', display_name: 'Meshy 4', provider: 'meshy', backend: 'hosted', capability: 'text-to-3d', status: 'untested', last_verified_at: null, pricing: { input: '0.10', output: null, unit: 'generation' }, quality_strengths: null, setup_required: true },
          { model_id: 'tripo3d', display_name: 'TripoSR', provider: 'tripo', backend: 'hosted', capability: 'image-to-3d', status: 'untested', last_verified_at: null, pricing: { input: '0.06', output: null, unit: 'generation' }, quality_strengths: null, setup_required: true },
        ];
        if (sid === 'game') return [
          { model_id: 'sprite-gen-1', display_name: 'Sprite Gen AI', provider: 'replicate', backend: 'hosted', capability: 'sprite-gen', status: 'verified', last_verified_at: '2026-05-01T00:00:00Z', pricing: { input: '0.02', output: null, unit: 'generation' }, quality_strengths: null, setup_required: false },
          { model_id: 'texture-gen-1', display_name: 'Texture Gen AI', provider: 'replicate', backend: 'hosted', capability: 'texture-gen', status: 'untested', last_verified_at: null, pricing: { input: '0.03', output: null, unit: 'generation' }, quality_strengths: null, setup_required: false },
        ];
        if (sid === 'avatar') return [
          { model_id: 'face-gen-1', display_name: 'Face Gen AI', provider: 'replicate', backend: 'hosted', capability: 'face-gen', status: 'verified', last_verified_at: '2026-05-01T00:00:00Z', pricing: { input: '0.03', output: null, unit: 'generation' }, quality_strengths: null, setup_required: false },
          { model_id: 'talking-head-1', display_name: 'Talking Head', provider: 'replicate', backend: 'hosted', capability: 'talking-head', status: 'untested', last_verified_at: null, pricing: { input: '0.05', output: null, unit: 'generation' }, quality_strengths: null, setup_required: false },
        ];
        if (sid === 'music') return [
          { model_id: 'stable-audio-2', display_name: 'Stable Audio 2.0', provider: 'stability_audio', backend: 'hosted', capability: 'music-gen', status: 'verified', last_verified_at: '2026-05-05T00:00:00Z', pricing: { input: '0.09', output: null, unit: 'generation' }, quality_strengths: null, setup_required: false },
          { model_id: 'tts-1', display_name: 'TTS-1', provider: 'openai_tts', backend: 'hosted', capability: 'tts', status: 'verified', last_verified_at: '2026-05-05T00:00:00Z', pricing: { input: '0.015', output: null, unit: '1k_chars' }, quality_strengths: null, setup_required: false },
        ];
        return [];
      }
      case 'get_setup_wizard': {
        const p = args?.provider ?? '';
        const wizards: Record<string, any> = {
          stability: { id: 'stability', display_name: 'Stability AI', homepage: 'https://stability.ai', pricing_page: 'https://platform.stability.ai/pricing', pricing_verified_at: '2026-05-01', auth_type: 'bearer_token', free_tier: null, capabilities: ['text-to-3d'], quality_strengths: null, setup_steps: [{ kind: 'external_link', title: 'Sign up', url: 'https://stability.ai' }, { kind: 'paste_token', title: 'Paste key', field_label: 'Stability API Key', model_id: 'stability_global' }, { kind: 'verify', title: 'Verify', deep: false }, { kind: 'done' }], models: [] },
          meshy: { id: 'meshy', display_name: 'Meshy AI', homepage: 'https://meshy.ai', pricing_page: 'https://meshy.ai/pricing', pricing_verified_at: '2026-05-01', auth_type: 'api_key_header', free_tier: '200 credits/mo', capabilities: ['text-to-3d'], quality_strengths: null, setup_steps: [{ kind: 'external_link', title: 'Sign up', url: 'https://meshy.ai' }, { kind: 'paste_token', title: 'Paste key', field_label: 'Meshy API Key', model_id: 'meshy_global' }, { kind: 'verify', title: 'Verify', deep: false }, { kind: 'done' }], models: [] },
          tripo: { id: 'tripo', display_name: 'TripoAI', homepage: 'https://www.tripo3d.ai', pricing_page: 'https://www.tripo3d.ai/app/subscription', pricing_verified_at: '2026-05-01', auth_type: 'bearer_token', free_tier: '20 credits/mo', capabilities: ['image-to-3d'], quality_strengths: null, setup_steps: [{ kind: 'external_link', title: 'Sign up', url: 'https://www.tripo3d.ai' }, { kind: 'paste_token', title: 'Paste key', field_label: 'TripoAI API Key', model_id: 'tripo_global' }, { kind: 'verify', title: 'Verify', deep: false }, { kind: 'done' }], models: [] },
        };
        if (wizards[p]) return wizards[p];
        throw new Error(`No wizard for provider '${p}'`);
      }
      case 'verify_provider_key':
        return { provider: args?.provider ?? '', key_valid: true, models_total: 3, models_verified: 3, models_denied: 0, models_tier_required: 0, models_deprecated: 0, models_errored: 0, error_message: null };
      case 'store_key':
        return null;

      // ── Settings panel commands ────────────────────────────────────────────
      case 'get_service_registry':
        return [];
      case 'get_vram_budget':
        return 12;
      case 'get_job_queue':
        return [];
      case 'get_hf_token_hint':
        return '';
      case 'get_governance_state':
        return { governance_dir: 'C:/governance', file_count: 0, is_valid: true };

      // ── Folder watcher + clean mode ────────────────────────────────────────
      case 'list_folder_watchers':
        return [];
      case 'list_watcher_logs':
        return [];
      case 'get_clean_mode_config':
        return { enabled: false, hide_branding: false, minimal_ui: false };

      // ── Email Reputation / DMARC workspace ────────────────────────────────
      case 'ensure_dmarc_server':
        return null;
      case 'list_domains':
        return [{ id: 'd1', domain: 'example.com', active: true }];
      case 'get_domain_dashboard':
        return { health_score: 95, dmarc_pass_rate: 0.98, spf_alignment_rate: 0.97, dkim_alignment_rate: 0.96, policy_p: 'none', known_senders: 5, unknown_senders: 2, suspicious_senders: 0 };
      case 'get_domain_reports':
        return [];
      case 'get_domain_sources':
        return [{ id: 's1', source_ip: '1.2.3.4', source_type: 'ESP', vendor_name: 'Google', count: 100, dmarc_pass: 100, spf_pass: 100, dkim_pass: 100, status: 'authorized' }];
      case 'get_domain_alerts':
        return [{ id: 'a1', alert_type: 'New IP', source_ip: '5.6.7.8', severity: 'low', occurred_at: new Date().toISOString(), acknowledged: false }];
      case 'get_domain_dns_history':
        return [];
      case 'get_domain_summaries':
        return [{ id: 'sum1', domain_id: 'd1', ai_summary: 'All good. Keep monitoring.', period_start: '2026-04-01', period_end: '2026-04-30', created_at: new Date().toISOString() }];
      case 'get_domain_records':
        return [];
      case 'check_domain_dns':
        return { dmarc_record: 'v=DMARC1; p=none;', spf_record: null, dkim_record: null, bimi_record: null, mta_sts_policy: null };
      case 'add_domain':
        return 'd2';
      case 'remove_domain':
        return null;
      case 'generate_domain_summary':
        return null;
      case 'authorize_source':
        return null;
      case 'seed_demo_data':
        return null;
      case 'upload_rua_files':
        return null;
      case 'save_writing_document':
        return '/tmp/doc.md';
      case 'ingest_document':
        return null;

      // ── Copilot ────────────────────────────────────────────────────────────
      case 'copilot_is_available':
        return false;
      case 'execute_copilot_single_turn':
        return { content: 'Mock copilot response', finish_reason: 'stop' };

      // ── Music model cache ──────────────────────────────────────────────────
      case 'check_model_cached':
        return false;

      // ── Catch-all: throw so component .catch() handlers activate ──────────
      default:
        throw new Error(`mock: unhandled invoke command '${cmd}'`);
    }
  };

  // Mock for Tauri's listen (direct API if used)
  window.__TAURI_INTERNALS__.listen = async function(event: string, handler: any) {
    window.__TAURI_MOCK_LISTENERS__[event] = window.__TAURI_MOCK_LISTENERS__[event] || [];
    window.__TAURI_MOCK_LISTENERS__[event].push(handler);
    return async function() {};
  };

  // Emit telemetry every second to satisfy the metrics/resource panels
  setInterval(function() {
    const listeners = window.__TAURI_MOCK_LISTENERS__['telemetry:update'];
    if (listeners) {
      listeners.forEach(function(h: any) {
        if (typeof h === 'function') h({
          payload: {
            cpu_usage: 45.0,
            cpu_temp: null,
            memory_used_mb: 500,
            memory_total_mb: 16000,
            gpu_vram_kb: null,
            gpu_temperature: null,
            active_streams: 0,
            model_throughputs: [],
            recommendations: ['High CPU usage detected. Consider pausing background apps.'],
          },
        });
      });
    }
  }, 1000);
}
