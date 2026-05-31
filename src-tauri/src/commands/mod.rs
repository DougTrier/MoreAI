// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

//! commands/mod.rs — Command Module Root
//! =======================================
//! Re-exports all Tauri command modules. Add new command modules here
//! as phases progress. Each module is backend-only — no business logic
//! in React.

pub mod catalogue;
pub mod compression;
pub mod driver_deployer;
pub mod engine;
pub mod engine_repository;
pub mod evidence;
pub mod fs;
pub mod governance;
pub mod gpu;
pub mod health;
pub mod hf_download;
pub mod marketing;
pub mod metrics;
pub mod models;
pub mod music;
pub mod ollama;
pub mod ollama_server;
pub mod openrouter;
pub mod p2p;
pub mod port_manager;
pub mod route_catalog;
pub mod sessions;
pub mod sfx;
pub mod style_trainer;
pub mod tasks;
pub mod terminal;
pub mod verification;
pub mod video;
pub mod voice;
pub mod voice_changer;
pub mod voice_converter;
pub mod voice_extractor;
pub mod voice_trainer;
// AUDIT-CRIT-007: pub mod threed removed — permanently deleted feature
pub mod brand_memory;
pub mod channel_presets;
pub mod context_suggestions;
pub mod cost;
pub mod doc_creator;
pub mod fabric;
pub mod git;
pub mod image_editor;
pub mod knowledge;
pub mod orchestrator;
pub mod pipeline_engine;
pub mod pipeline_executor;
pub mod prompt_versioning;
pub mod python_sidecar;
pub mod replay;
pub mod secrets;
pub mod site_survey;
pub mod task_graph;
pub mod translation;
pub mod validation_harness;
pub mod video_editor;
pub mod worker_registry;
pub mod workflow;
pub mod writing_studio;
// AUDIT-CRIT-007: pub mod game_studio / avatar_studio removed — permanently deleted features
pub mod adversarial_swarm;
pub mod agent_layer;
pub mod arce_engine;
pub mod audit_chain;
pub mod autonomy;
pub mod bootstrap;
pub mod bridge_agent;
pub mod compile_loop;
pub mod connector_layer;
pub mod consensus;
pub mod context_registry;
pub mod contract_validator;
pub mod daily_briefing;
pub mod digital_twin;
pub mod execution_intelligence;
pub mod executor;
pub mod external_apps;
pub mod federation;
pub mod firmware_revival;
pub mod folder_watcher_service;
pub mod goal_drift;
pub mod growth;
pub mod hardware_bridge;
pub mod hardware_scanner;
pub mod hardware_vision;
pub mod intelligence_feed;
pub mod learning_pathway;
pub mod legacy_protocol;
pub mod living_pipelines;
pub mod lockfile;
pub mod manual_agent;
pub mod mcp;
pub mod model_fabric;
pub mod multi_app_pipeline;
pub mod negotiation;
pub mod onboarding;
pub mod orchestra_mode;
pub mod p2p_knowledge;
pub mod performance_monitor;
pub mod plan_simulation;
pub mod policy_engine;
pub mod policy_schema;
pub mod project_context;
pub mod project_memory;
pub mod reasoning_memory;
pub mod repo_index;
pub mod role_hash;
pub mod scheduler;
pub mod schema_extractor;
pub mod skill_compiler;
pub mod skill_executor;
pub mod skill_registry;
pub mod skill_validator;
pub mod social;
pub mod swarm;
pub mod swarm_dispatch;
pub mod swarm_presets;
pub mod trace_writer;
pub mod unified_agent;
pub mod worker_dispatch;
pub mod workflow_archaeology;
pub mod workflow_coach;
pub mod workflow_pattern;
pub mod workflow_templates;
// --- Pre-existing modules not previously declared ---
pub mod agent_orchestrator;
pub mod doc_extractor;
pub mod email_reputation;
pub mod embedding_sidecar; // 4-B: Local embedding index + semantic search // 4-C-2: Orchestrator + Worker pattern
                           // --- Agent Performance Phase --- Task List 5-7-2026 ---
pub mod agent_contracts;
pub mod autonomous_optimizer;
pub mod behavior_tracker;
pub mod context_bus;
pub mod context_compressor;
pub mod dag_compiler;
pub mod dynamic_router;
pub mod execution_mode;
pub mod execution_summary;
pub mod federated_intelligence;
pub mod flight_recorder;
pub mod knowledge_graph;
pub mod learned_execution;
pub mod model_profiler;
pub mod predictive_prewarmer;
pub mod risk_predictor;
pub mod semantic_cache;
pub mod session_skills;
pub mod swarm_gate;
pub mod workflow_reflector;
// --- Sprint 1 Agent Velocity Tasks (Claude) ---
pub mod catalog_refresh;
pub mod code_sprint;
pub mod file_reservation;
pub mod invariant_scanner;
pub mod loop_detector;
pub mod patch_gate;
pub mod provider_matrix;
pub mod translation_layer;
// AUDIT-CRIT-007: pub mod threed_pipeline removed — permanently deleted feature
pub mod pricing;
// -- Wiring audit additions --
pub mod agent_chatter;
pub mod agent_router;
pub mod causal_attribution;
pub mod code_brain;
pub mod confidence_scorer;
pub mod copilot;
pub mod decision_ledger;
// pub mod engine_head; // truncated file -- excluded
pub mod execution_replay;
pub mod explainability;
pub mod federated_pool;
// pub mod governance_head; // truncated file -- excluded
// pub mod governance_new; // conflicts with governance.rs (same command names) -- excluded
pub mod governance_pack;
pub mod invariant_engine;
pub mod learned_execution_engine;
pub mod local_sandbox;
pub mod lsp_client;
pub mod model_probe;
pub mod playbook_parser;
// pub mod project_workspace; // conflicts with project_memory.rs (same command names) -- excluded
pub mod recursive_orchestration;
pub mod red_team_swarm;
pub mod resource_governor;
pub mod rigor;
pub mod router_learning;
pub mod skill_distiller;
pub mod soft_budget_tracker;
pub mod trusted_peer;
pub mod unified_asset_graph;
// pub mod worker_dispatch; // already declared above -- excluded duplicate
// -- Easy Button / Auto-Swarm / BitNet (The Swarm Task List) --
pub mod agent_skills;
pub mod ai_webview;
pub mod alignment_mirror;
pub mod bitnet_server;
pub mod browser;
pub mod browser_cli;
pub mod chat_pipeline;
pub mod cli_bus;
pub mod cli_config_inject;
pub mod cli_operator;
pub mod cli_simulator;
pub mod cognitive_load;
pub mod conductor_mode;
pub mod context_broker;
pub mod convergence_verification;
pub mod easy_swarm;
pub mod execution_contracts;
pub mod execution_debt;
pub mod execution_dna;
pub mod fractal_swarm;
pub mod hardware_scan;
pub mod integration_surfaces;
pub mod intent_clarity;
pub mod mcp_server;
pub mod mesh_router;
pub mod p2p_cli_federation;
pub mod patch_capsule;
pub mod provider_sync;
pub mod shadow_swarm;
pub mod signed_contracts;
pub mod swarm_headroom;
pub mod swarm_observatory;
pub mod temporal_context;
pub mod topology_map;
pub mod work_ledger;
// --- Optimization Roadmap ---
pub mod adaptive_replanner;
pub mod colosseum;
pub mod colosseum_battleship;
pub mod colosseum_chess;
pub mod colosseum_engine;
pub mod colosseum_mastermind;
pub mod colosseum_monopoly;
pub mod colosseum_uno;
pub mod colosseum_wordle;
pub mod context_budget;
pub mod context_distillation;
pub mod failure_patterns;
pub mod intent_decomposer;
pub mod micro_cache;
pub mod model_hot_cache;
pub mod prompt_cache;
pub mod prompt_template_learning;
pub mod quant_advisor;
pub mod role_badges;
pub mod skill_specialization;
pub mod speculative_executor;
pub mod streaming_merge;
pub mod sub_query_cache;
pub mod token_efficiency;
// IDE Agent Loop — VS Code / Cursor-style tool-calling for IDE models
pub mod agent_tools;
// Phase 7: Shared non-streaming model completion layer
pub mod model_completion;
// IDE Debate Mode — git worktree sandbox for two-agent evidence debates (I0/I1)
pub mod debate;
// ARCH-001: DB-backed agent command policy engine (CRUD UI layer)
pub mod agent_policy;
// The Bee Bot — Phase B1: template matching + conversation/event logging
pub mod bee;
// The Bee Bot — Piper TTS sidecar launcher (port 7874)
pub mod bee_tts;
// DugBee OS & Info Skills (Phase D1)
pub mod dugbee_os;
pub mod dugbee_skills;
// Centralized Port Management System
pub mod port_registry;
// DugBee Voice Bridge — Turn Manager, Briefing Queue, Agent Routing, Panel Mode
pub mod voice_conductor;
// DugBee Brain — Pluggable intelligence layer + session management
pub mod dugbee_brain;
// DugBee App Bridge — Desktop AI app CLI bridges (D-B2)
pub mod app_bridge;
// DugBee Shell Skill Registry — governed tier-based shell execution (D2)
pub mod shell_skill_registry;
// DugBee Briefing Bus — agent → DugBee persistent briefing queue (D3)
pub mod dugbee_briefing_bus;
// DugBee Work Assist — diagnostic-and-repair workflow orchestrator (D5)
pub mod work_assist;
// DugBee Document Generation Agent — read files → AI draft → open in Word (D6)
pub mod dugbee_doc_gen;
// DugBee Social Campaign Automation — governed post drafting + campaign memory (D7)
pub mod social_campaign;
// DugBee Meeting Conductor — "Assemble the Room" multi-agent facilitation (D8)
pub mod meeting_conductor;
// DugBee Screen Observer — context-aware observe-only screen awareness (D9)
pub mod screen_observer;
// DugBee Ambient Context — situation-awareness synthesis from all D-series modules (D10)
pub mod ambient_context;
// COE-2: Full App Context Feed — global in-memory context for brain injection
pub mod coe_context;
// COE-4: Spokesperson Session Persistence — cross-tab conversation history
pub mod coe_session;
