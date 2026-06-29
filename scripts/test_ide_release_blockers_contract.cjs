// scripts/test_ide_release_blockers_contract.cjs
// Static guard for the IDE release-blocker fixes that must survive refactors.

const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const fail = (message) => {
  console.error(`IDE release blocker contract failed: ${message}`);
  process.exit(1);
};

const ide = read('src/components/IdeWorkspace.tsx');
const ideEditor = read('src/components/IdeEditor.tsx');
const css = read('src/components/IdeWorkspace.css');
const beeStrip = read('src/components/BeeStrip.tsx');
const coeIde = read('src/lib/coeIdeContract.ts');
const conductor = read('src-tauri/src/commands/conductor_mode.rs');
const agentTools = read('src-tauri/src/commands/agent_tools.rs');
const agentKernel = read('src-tauri/src/agent_kernel.rs');
const tauriLib = read('src-tauri/src/lib.rs');
const governancePack = read('src-tauri/src/commands/governance_pack.rs');
const mock = read('e2e/mock-tauri.ts');
const conductorEventsMigration = read('src-tauri/migrations/0310_conductor_events_audit_repair_types.sql');
const pkg = JSON.parse(read('package.json'));

if (!ide.includes("filterSelectableModels(allModels, { purpose: 'chat' })")) {
  fail('Conductor fallback assignment must use shared selectable chat-model filtering.');
}

if (!ide.includes('const refreshWorkspaceTree = useCallback')
  || !ide.includes("refreshWorkspaceTree('agent write_file')")
  || !ide.includes("refreshWorkspaceTree('conductor write_file')")
  || !ide.includes("refreshWorkspaceTree('active agent polling')")) {
  fail('IDE agent and Conductor writes must refresh the workspace tree without requiring a browser refresh.');
}

if (!ide.includes("localStorage.getItem('ide_orchestra_live_assignments')")
  || !ide.includes("localStorage.setItem('ide_orchestra_live_assignments'")
  || !ide.includes("localStorage.setItem('ide_local_model_ids', JSON.stringify(localIds))")
  || !ide.includes("localStorage.setItem('ide_online_model_ids', JSON.stringify(onlineIds))")) {
  fail('IDE Conductor teams and live assignment cards must survive a renderer refresh.');
}

if (!ide.includes('data-testid="ide-command-approval-dialog"') || !ide.includes('createPortal(') || !ide.includes('document.body')) {
  fail('IDE command approval dialog must be portaled to document.body with a stable test id.');
}

if (!ide.includes('autoApproveCommandsRef.current') || !ide.includes('Auto-approved command policy prompt.')) {
  fail('IDE auto-approve command state must be live-synced and must bypass command approval prompts.');
}

if (!ide.includes('const [agentAllowWrite, setAgentAllowWrite] = useState(true);')
  || !ide.includes("type AgentPersona = 'none' | 'auditor';")
  || !ide.includes("localStorage.removeItem('agent_persona')")
  || !ide.includes("if (agentPersona === 'auditor')")
  || !ide.includes('setAgentAllowWrite(false)')
  || !ide.includes('setAgentAllowWrite(true)')
  || !ide.includes('Audit (read-only)')) {
  fail('IDE Agent coding must default to write-enabled none mode, with Audit as the only explicit read-only focus.');
}

if (!ide.includes('buildAgentPlainTextFileWrites')
  || !ide.includes('inferRequestedFilePathFromText')
  || !ide.includes('agent plain-text file fallback')
  || !mock.includes('routing-matrix-agent-plain-html')) {
  fail('IDE Agent Mode must recover when local models return full file content as plain text instead of calling write_file.');
}

if (!ide.includes('resolveOllaGpuLaneCounts')
  || !ide.includes('activeIdeAssistantCount')
  || !ide.includes('/ ${activeIdeAssistantCount} assistants')
  || !ide.includes('localLaneCounts.forEach((count, id)')) {
  fail('IDE local swarm activation must preserve assistant lane counts as model instance counts.');
}

for (const removedPersona of ['value="architect"', 'value="refactor"', 'value="explainer"']) {
  if (ide.includes(removedPersona)) {
    fail(`IDE Agent rail must not expose extra persona option ${removedPersona}; coding should stay simple.`);
  }
}

if (!css.includes('.ide-persona-select option')
  || !css.includes('.ide-agent-budget-select option')
  || !css.includes('color-scheme: dark')) {
  fail('IDE Agent select controls must force dark option colors so native dropdowns remain readable.');
}

if (!ide.includes('allowWrite: agentAllowWrite') || !ide.includes('allowTerminal: agentAllowTerminal') || !ide.includes('maxDepth: 5')) {
  fail('IDE Orchestra must pass governed full-tooling permission flags into execute_conductor_session.');
}

if (!conductor.includes('execute_agent_loop(') || !conductor.includes('AgentLoopInput') || !conductor.includes('Orchestra Full-Tooling Contract')) {
  fail('Conductor/Orchestra workers must run through the governed IDE agent loop, not plain completion calls.');
}

if (!conductor.includes('run_orchestrator_audit(') || !conductor.includes('fallback_repair_assignments(') || !conductor.includes('conductor:repair_started')) {
  fail('Conductor/Orchestra must audit worker evidence and dispatch governed repair workers when the audit rejects the result.');
}

for (const eventType of [
  'audit_completed',
  'repair_assigned',
  'repair_failed',
  'repair_completed',
  'final_audit_completed',
]) {
  if (!conductor.includes(`"${eventType}"`) || !conductorEventsMigration.includes(`'${eventType}'`)) {
    fail(`Conductor event type ${eventType} must be allowed by the conductor_events migration.`);
  }
}

if (!conductor.includes('delegation_depth: Some(1)') || !conductor.includes('subagent_model_ids: Some(worker_model_ids.clone())')) {
  fail('Conductor/Orchestra workers must receive recursive subagent delegation context.');
}

if (!agentTools.includes('"delegate_subagent"')
  || !agentTools.includes('agent:subagent_started')
  || !agentTools.includes('agent:subagent_completed')) {
  fail('IDE agent loop must expose real recursive delegate_subagent tooling with visibility events.');
}

if (!agentTools.includes('GovernedCommandProgress')
  || !agentTools.includes('stop_governed_command_heartbeat(&mut heartbeat).await')
  || !agentTools.includes('run_command exited with status')
  || !agentTools.includes('wait_for_agent_cancel(approval_cancel)')) {
  fail('IDE run_command must expose progress, report non-zero exits, and allow Stop to cancel approval waits.');
}

if (conductor.includes('let worker_req = crate::commands::model_completion::CompletionRequest')) {
  fail('Conductor/Orchestra worker execution must not regress to staged model_completion worker requests.');
}

if (!css.includes('z-index: 2147483600') || !css.includes('max-height: calc(100vh - 32px)')) {
  fail('IDE approval overlay must stay above the app shell and inside the viewport.');
}

if (!css.includes('.ide-prompt-input-area')
  || !css.includes('max-height: min(48vh, 430px)')
  || !css.includes('overflow-y: auto')
  || !css.includes('.ide-prompt-actions')
  || !css.includes('position: sticky')
  || !css.includes('bottom: 0')) {
  fail('IDE right-panel prompt controls must stay reachable by scrolling the input area and pinning the action row.');
}

if (!mock.includes('__MORE_AI_E2E_IDE_AUDIT__') || !mock.includes('deepseek-v4-flash-openrouter-free')) {
  fail('Playwright no-money IDE audit profile must include DeepSeek/OpenRouter-style rows.');
}

if (!mock.includes('audit_verdict') || !mock.includes('audit_accepted') || !ide.includes('## Audit Verdict')) {
  fail('No-money IDE Conductor coverage must surface the audit-out verdict to the user.');
}

if (!ide.includes('Conductor Running') || !ide.includes('conductor:worker_started') || !ide.includes('agent:subagent_started')) {
  fail('IDE Conductor runs must show live worker/tool/subagent progress instead of appearing hung.');
}

if (!ide.includes('CONDUCTOR FILE:') || !ide.includes('task: conductorTask')) {
  fail('Full-tooling Conductor runs must pass loaded Conductor file contents into backend planning.');
}

if (!ide.includes('setOrchestraLiveAssignments') || !ide.includes('liveAssignments={orchestraLiveAssignments}')) {
  fail('IDE Orchestra slots must fill from live Conductor assignments before assistant text exists.');
}

if (!ide.includes("(ideMode === 'manual' || ideMode === 'conductor')") || !ide.includes("(ideMode === 'conductor' || agentSubMode === 'agent')")) {
  fail('Conductor mode must expose Write files / Run commands permissions instead of relying on hidden agent state.');
}

if (!ide.includes('CONDUCTOR_MAX_OPENROUTER_WORKERS')
  || !ide.includes('createProviderBalancedConductorTeam')
  || !ide.includes('getConductorOpenRouterOverloadMessage')) {
  fail('Conductor team assignment must cap OpenRouter and prefer a local/direct/OpenRouter provider mix.');
}

if (!ide.includes('recommendConductorTeamModels')
  || !ide.includes('runtimeOrchestraIds')
  || !ide.includes('getConductorTargetWorkerCount')
  || !ide.includes('runtimeOrchestraIds.length < conductorTargetWorkerCount')
  || !ide.includes('applyConductorTeamModels(resolvedConductorTeamModels, conductorTargetWorkerCount)')
  || !ide.includes('workerModelIds: runtimeOrchestraIds')
  || !ide.includes('lightning button remains a preview/manual override, not a required step')) {
  fail('Conductor Send must auto-assign a hardware-aware worker team; Assign Team cannot be required for normal execution.');
}

if (ide.includes('return allModels.map(m => m.id)')
  || !ide.includes('IDE execution must be explicit')
  || !ide.includes('activeIdeModelIds.length === 0 && !isConductorMode')) {
  fail('IDE/Conductor execution must not default an empty worker selection to every imported model.');
}

if (!ide.includes('data-testid="ide-hard-stop-all"')
  || !ide.includes('const hasHardStopTarget')
  || !ide.includes('orchestraLiveAssignments.some(a => a.status ===')
  || !ide.includes('disabled={hardStopBusy || !hasHardStopTarget}')
  || !ide.includes("kernel_cancel_all_sessions")
  || !ide.includes('Hard Stop sent to')) {
  fail('IDE must expose a Hard Stop All control that cancels every registered agent/conductor session.');
}

if (!ide.includes('data-testid="ide-conductor-clear-project"')
  || !ide.includes('handleClearConductorProject')
  || !ide.includes('setConductorFiles([])')
  || !ide.includes('setSelectedConductorId(null)')
  || !ide.includes('setSelectedLocalIdeIds(new Set())')
  || !ide.includes('setSelectedIdeOnlineIds(new Set())')
  || !ide.includes('setOrchestraLiveAssignments([])')) {
  fail('Conductor mode must expose a non-destructive Clear Project action that clears files, conductor, workers, and live assignments.');
}

if (!agentKernel.includes('pub async fn cancel_all(&self)')
  || !agentKernel.includes('kernel_cancel_all_sessions')
  || !tauriLib.includes('agent_kernel::kernel_cancel_all_sessions')) {
  fail('Hard Stop All must be backed by a registered kernel_cancel_all_sessions Tauri command.');
}

if (!agentTools.includes('wait_for_agent_cancel(write_cancel)')
  || !agentTools.includes('pending.remove(&request_id)')) {
  fail('Per-file write confirmation waits must be released by Hard Stop cancellation.');
}

if (!agentTools.includes('fn resolve_path(workspace: &str, rel: &str)')
  || !agentTools.includes('if !resolved.starts_with(&ws)')
  || !agentTools.includes('Parent traversal requires explicit user authorization')
  || !agentTools.includes('command_has_directory_escape(command)')
  || !agentTools.includes('run_command blocked: parent directory escape is outside the current agent working folder')) {
  fail('IDE agent file and command tools must stay inside the workspace boundary unless explicit authorization is required.');
}

if (!conductor.includes('ensure_conductor_not_cancelled')
  || !conductor.includes('conductor_cancel_session_id')
  || !conductor.includes('get_or_register(&conductor_cancel_session_id)')) {
  fail('Conductor root sessions must register cancellation checkpoints for Hard Stop.');
}

if (!conductor.includes('parse_conductor_plan(&plan_result.text, &worker_model_ids, &task)')
  || !conductor.includes('Conductor planning did not produce valid worker JSON')) {
  fail('Conductor invalid-plan fallback must include the user task and concrete tool-oriented worker directives.');
}

if (!agentTools.includes('extract_printed_tool_calls')
  || !agentTools.includes('validate_printed_tool_recovery')
  || !agentTools.includes('printed_tool_call_from_value')
  || !agentTools.includes('is_known_agent_tool_name')
  || !agentTools.includes('Recovered {recovered} printed tool request(s)')
  || !agentTools.includes('Rejected noisy printed tool batch')
  || !agentTools.includes('let printed_calls = extract_printed_tool_calls(&text_parts.join("\\n\\n"))')) {
  fail('IDE Autopilot must recover local models that print JSON tool requests instead of native tool calls.');
}

if (agentTools.includes("Good examples: 'Next: fix test in Y after editing Z'")) {
  fail('message_next_agent tool description must not seed stale generic handoff examples into local models.');
}

if (!agentTools.includes('model_has_uncertain_ide_tool_calling')
  || !agentTools.includes('retain_core_coding_tools_for_uncertain_model')
  || !agentTools.includes('reduce_uncertain_model_tool_batch')
  || !agentTools.includes('model_has_uncertain_ide_tool_calling(&model_name)')
  || !agentTools.includes('Tool-calling uncertain model requested {original_tool_count} tool call(s); executing one core coding action at a time.')
  || !agentTools.includes('printed unknown tool')
  || !agentTools.includes("i'm sorry, but i can't complete this task")
  || !agentTools.includes('requires significant development effort')
  || !agentTools.includes("since i can't directly create files or run commands here")
  || !agentTools.includes('looks_like_placeholder_file_content')
  || !agentTools.includes('placeholder/stub content is not a valid implementation')
  || !agentTools.includes('command_requires_missing_manifest')
  || !agentTools.includes('Node package command requested but no package.json exists')
  || !agentTools.includes('Cargo command requested but no Cargo.toml exists')
  || !agentTools.includes('let use_native_tools = !model_has_uncertain_ide_tool_calling(model_name)')
  || !agentTools.includes('"list_dir"')
  || !agentTools.includes('"write_file"')
  || !agentTools.includes('"run_command"')) {
  fail('Tool-calling-uncertain local models must be restricted to the core coding toolset.');
}

if (!agentTools.includes('let base_sys = {')
  || !agentTools.includes('## Session Mode Instructions')
  || !agentTools.includes('Do not mix prose with tool JSON')
  || !agentTools.includes('format!("{base_sys}\\n\\n---\\n## Session Mode Instructions\\n{extra_sys}\\n---")')
  || agentTools.includes('let sys = input.system_prompt.clone().unwrap_or_else')) {
  fail('IDE session/persona/autopilot prompts must append to the base IDE engineer prompt, not replace it.');
}

if (agentTools.includes('Before each tool call, state in ONE sentence')) {
  fail('IDE agent prompt must not instruct local models to mix prose with tool calls.');
}

if (agentTools.includes('build_peer_message_context()') || agentTools.includes('{peer_msg_ctx}')) {
  fail('IDE agent prompts must not inject global peer messages; stale handoffs contaminate fresh coding runs.');
}

if (!agentTools.includes('call_ollama_native_stream')
  || !agentTools.includes('build_ollama_native_messages')
  || !agentTools.includes('provider_type == "ollama"')
  || !agentTools.includes('crate::commands::ollama_server::ensure_ollama_running(&app)')
  || !agentTools.includes('format!("{base}/api/chat")')) {
  fail('IDE Ollama agent runs must use the same native /api/chat readiness path as Chat.');
}

if (!read('src-tauri/src/commands/ollama_server.rs').includes('ollama_executable()')
  || !read('src-tauri/src/commands/ollama_server.rs').includes('Programs')
  || !read('src-tauri/src/commands/ollama_server.rs').includes('Ollama')
  || !read('src-tauri/src/commands/ollama_server.rs').includes('ollama_tokio_command()')) {
  fail('Ollama lifecycle manager must resolve the installed Windows ollama.exe instead of assuming PATH.');
}

if (!ide.includes('call the IDE tools directly')
  || !ide.includes('Prefer native tool calls')
  || !ide.includes('output exactly one real JSON object for one available file, search, diagnostic, browser, or run action with all required arguments')
  || !ide.includes('handoff notes, memory probes, tool-authoring requests')
  || !ide.includes('no markdown fence, no examples, no placeholders')
  || !ide.includes('scaffolding is not completion')
  || !ide.includes('Hello World must be followed by real requested behavior')
  || !ide.includes('No project folder is open. Open a folder in the Explorer before running the IDE agent.')) {
  fail('IDE Autopilot prompt must tell models to use tools directly instead of instructing the user.');
}

for (const required of [
  'SessionToolDef',
  'source: String',
  'approved_at: String',
  'workspace_tool_file',
  '.more_ai/tools/{tool_name}.tool.json',
  'load_workspace_tools_into_session',
  'load_open_project_root_snapshot',
  'Open Project Root (IDE Explorer)',
  'The folder open in the left IDE Explorer is the project/workspace root',
  'Never ask the user to provide the project folder, file tree, or working directory',
  'Do not use `run_command` for `ls`, `dir`, or simple file listing',
  'Project memory is per workspace',
  'working_dirs',
  'session_working_dir_key',
  'resolve_session_path',
  'command_has_directory_escape',
  'session_dir_after_successful_command',
  'current agent working folder',
  'Parent traversal requires explicit user authorization',
  'Agent working directory is now',
  'list_session_tools',
  'promote_session_tool',
  'import_workspace_tool',
  'revoke_session_tool',
  'Session tool \'{}\' executed through governed run_command',
  'is_placeholder_handoff_message',
  'message_next_agent rejected: this looks like a placeholder/example handoff',
  'fix test in y after editing z',
  'implement github actions',
  'printed_tool_recovery_block_reason',
  'accepts the first recoverable action tool from small batches',
  'printed_tool_recovery_accepts_first_recoverable_action_from_small_batch',
  'printed_tool_recovery_skips_blocked_leading_call',
  'printed fallback cannot store handoff messages',
  'printed ledger probe was rejected',
  'printed tool-authoring request was rejected',
  'looks_like_autopilot_instructional_stop',
  'once i have the project folder structure',
  'please provide more details',
  'how do you want me to continue',
  '<function-name>',
  'printed_tool_noise',
  'looks_like_build_app_task',
  'looks_like_shallow_scaffold_completion',
  'autopilot_completion_needs_more_work',
  'modified_files_are_only_scaffold',
  'Autopilot quality gate failed',
  'Autopilot rejected a shallow scaffold and is continuing with implementation',
  'is_basic_listing_shell_command',
  'run_command refused for basic file/directory discovery',
  'Autopilot rejected an instructional stop and is continuing with tools',
  'DEFAULT_GOVERNANCE_READ_FILE',
  'GOVERNANCE_READ_ALLOWLIST',
  'list_governance_files',
  'read_governance_file',
  'governance file path must be relative and cannot contain parent traversal',
]) {
  if (!agentTools.includes(required)) {
    fail(`IDE session tool governance missing backend snippet: ${required}`);
  }
}

if (agentTools.includes('IDE_CODING_SOP_FILE')
  || agentTools.includes('load_ide_coding_sop')
  || agentTools.includes('Governance SOP: IDE Coding Template')
  || governancePack.includes('"IDE Coding Template.md"')) {
  fail('IDE Coding Template SOP must not be injected into IDE agent governance prompts or pack files.');
}

if ((agentTools.match(/store_peer_message\(message, Some\(session_id\)\)/g) || []).length !== 1) {
  fail('message_next_agent must persist exactly once inside its tool handler.');
}

for (const required of [
  'commands::agent_tools::list_session_tools',
  'commands::agent_tools::revoke_session_tool',
  'commands::agent_tools::promote_session_tool',
  'commands::agent_tools::import_workspace_tool',
]) {
  if (!tauriLib.includes(required)) {
    fail(`IDE session tool command is not registered: ${required}`);
  }
}

for (const required of [
  'IDE_TOOL_INSPECTOR_SESSION',
  'looksLikeNoisyPrintedToolDump',
  'printedToolNameCount >= 4',
  'Tool-calling uncertain model requested',
  'Autopilot detected a noisy local-model tool dump',
  'modelHasUncertainIdeToolCalling',
  "new Set(['not_installed', 'missing', 'unavailable', 'unsupported', 'not_applicable'])",
  'This Agent swarm has no runnable tool agent',
  'Agent Mode needs one runnable tool agent',
  'buildCurrentSwarmMembers',
  'Tool-calling uncertain',
  'isExplicitAgentContinuationPrompt',
  'const shouldUseAgentContinuation',
  'Fresh IDE jobs',
  "'make', 'build', 'program', 'develop'",
  'GOVERNED_IDE_TOOL_CATALOG',
  'LOCAL_TOOL_CALL_CONFORMANCE',
  'getToolInspectorSessionId',
  'refreshSessionTools',
  'importSessionTool',
  'exportSessionTool',
  'promoteSessionTool',
  'revokeSessionTool',
  'resetIdeLayout',
  'workspaceHealthItems',
  'ideTimelineItems',
  'ideCommandPaletteCommands',
  'ide-world-panel-stack',
  "type CenterView = 'editor' | 'agent' | 'tools' | 'plugins'",
  'renderToolsPage',
  'renderPluginsPage',
  "setCenterView('tools')",
  "setCenterView('plugins')",
  "format: 'more-ai.workspace-tool.v1'",
  "rightTab === 'ai' && centerView === 'editor' && String(ideMode) !== 'manual' && <div className=\"ide-prompt-input-area\"",
  'ide-agent-split',
  'ide-agent-pane--conversation',
  'ide-agent-pane--tools',
  'renderAgentToolItem',
  'renderAgentToolCall',
  'Agent Tools',
  'Workspace Health',
  'Tool Calls',
  'ide-command-palette-overlay',
  'Reset IDE Layout',
]) {
  if (!ide.includes(required)) {
    fail(`IDE world-class shell missing frontend snippet: ${required}`);
  }
}

for (const required of [
  'function formatAgentToolCallForCopy',
  'function formatMaybeJson',
  'Tool Calls:',
  '### Tool Call ${index + 1}:',
  '- Call ID:',
  '- Truncated:',
  'Error / Result:',
  '_Session: ${sessionId}_',
  '_Agent model: ${agentModelName',
  '_Selected IDE models: ${selectedModels}_',
  'activeIdeModels',
  'provider_type',
  'model_name',
]) {
  if (!ide.includes(required)) {
    fail(`IDE agent copy/export must preserve model/session/tool-call details: ${required}`);
  }
}

for (const required of [
  'terminalHistoryStorageKey',
  'terminalCwdLabel',
  'terminalStatusLabel',
  'visibleTerminalHistory',
  'copyTerminalTranscript',
  'clearTerminalHistory',
  'terminalRunningSessionId',
  'lastTerminalCommands',
  'stopTerminalCommand',
  'restartTerminalCommand',
  "execute_terminal_command_session",
  "cancel_terminal_command",
  'Project Memory',
  'loadProjectMemory',
  'saveProjectMemory',
  'archiveProjectMemory',
  'clearProjectMemory',
  'Project memory loaded for this workspace. Use it to resume safely after reload',
  'GitStatusSnapshot',
  'refreshGitStatus',
  'gitFilesByBucket',
  'Search / Replace',
  'runWorkspaceSearch',
  'replaceWorkspaceSearchResult',
  'replaceAllWorkspaceSearchResults',
  'workspaceSearchRegex',
  'simpleGlobMatch',
  'Problems',
  'diagnosticCounts',
  'Project Health',
  'projectHealthSummary',
  'Build Confidence',
  'buildConfidence',
  'Cost / Capability Planner',
  'capabilityPlanner',
  'IdeTaskRecord',
  'ideTaskBoardStorageKey',
  'promoteLatestPromptToTask',
  'updateIdeTaskStatus',
  'Task Board',
  'planned',
  'needs_review',
  'governanceOverrideStorageKey',
  'saveGovernanceOverride',
  'Governance',
  'Network: governed',
  'Destructive actions: confirm',
  'Workspace boundary: recursive inside root',
  'IDE SOP',
  'workspaceLayoutStorageKey',
  'layoutStorageKeyLoaded',
  'markdownPreviewOpen',
  'minimapEnabled',
  'writeLocalFileHistorySnapshot',
  '.more_ai/file-history/',
  'resolveAgentPromptReferences',
  '@file',
  '@selection',
  '@changed-files',
  '@symbol',
  'IDE_REFERENCE_TOKENS',
  'insertPromptReferenceToken',
  'terminalDiagnostics',
  'allIdeDiagnostics',
  'inlineAutocompleteEnabled',
  'renderMarkdownPreviewLine',
  'IDE_PROJECT_SNIPPETS',
  'Snippets',
  'Flight Recorder',
  'git_file_diff',
  'git_stage_file',
  'git_unstage_file',
  'git_discard_file',
  'git_commit_staged',
  'git_list_branches',
  'git_switch_branch',
  'git_create_branch',
  'gitDiffMode',
  'diffRowsFromUnified',
  'workspaceReplacePreview',
  'previewWorkspaceReplacement',
  'problemCountsByPath',
  'searchCountsByPath',
  'gitBucketsByPath',
  'terminalSessionsStorageKey',
  'createTerminalSession',
  'closeTerminalSession',
  'visualEvidenceStorageKey',
  'registerVisualEvidence',
  'compareLatestVisualEvidence',
  'visualCompareItems',
  'Visual evidence available: cite screenshot paths before marking UI work complete',
  'modelCompetencyStorageKey',
  'recordModelCompetency',
  'Agent Competency Profiles',
  'Human Approval Simulator',
  'Ask the Codebase Memory Graph',
  'debateSynthesis',
  'Agreed Changes',
  'Disputed Risks',
  'Debate Review - run a sandboxed',
  'runVisualUiRuleAudit',
  'Visual UI Rule Auditor',
  'ide-visual-rule-auditor-panel',
  'ide-visual-audit-issue',
]) {
  if (!ide.includes(required)) {
    fail(`IDE everyday workflow surface missing frontend snippet: ${required}`);
  }
}

for (const required of [
  'moreai-ide-open-find',
  'moreai-ide-open-replace',
  'moreai-ide-peek-definition',
  'moreai-ide-peek-references',
  'moreai-ide-quick-fix',
  'editor.action.revealDefinition',
  'editor.action.referenceSearch.trigger',
  'editor.action.quickFix',
  'editor.action.startFindReplaceAction',
  'actions.find',
]) {
  if (!ideEditor.includes(required)) {
    fail(`IDE Monaco current-file find/replace integration missing snippet: ${required}`);
  }
}

for (const required of [
  'COE_IDE_VOICE_COMMAND_EVENT',
  'classifyCoeIdeVoiceCommand',
  'explain_function',
  'agent_changes',
  'find_usages',
  'run_tests',
]) {
  if (!coeIde.includes(required)) {
    fail(`COE IDE voice command contract missing snippet: ${required}`);
  }
}

for (const required of [
  'classifyCoeIdeVoiceCommand(cleanedTrimmed)',
  'new CustomEvent(COE_IDE_VOICE_COMMAND_EVENT',
  "'dugbee_ide_voice_command'",
  "detail: 'ide'",
]) {
  if (!beeStrip.includes(required)) {
    fail(`BeeStrip DugBee IDE voice routing missing snippet: ${required}`);
  }
}

for (const required of [
  'COE_IDE_VOICE_COMMAND_EVENT',
  'CoeIdeVoiceCommandDetail',
  'handleIdeVoiceCommand',
  'moreai-ide-peek-references',
  'DugBee voice',
  'approval/autopilot policy',
]) {
  if (!ide.includes(required)) {
    fail(`IDE DugBee voice command listener missing snippet: ${required}`);
  }
}

for (const required of [
  'minimapEnabled?: boolean',
  'minimapEnabled = false',
  'inlineCompletionsEnabled?: boolean',
  'inlineCompletionContextLabel?: string',
  'registerInlineCompletionsProvider',
  'disposeInlineCompletions',
  'inlineSuggest: { enabled: inlineCompletionsEnabled',
  'createEditorOptions(readOnly, minimapEnabled, inlineCompletionsEnabled)',
  'updateOptions({ minimap: { enabled: minimapEnabled',
  'updateOptions({ inlineSuggest: { enabled: inlineCompletionsEnabled',
]) {
  if (!ideEditor.includes(required)) {
    fail(`IDE Monaco editor options missing snippet: ${required}`);
  }
}

for (const required of [
  'version?: string',
  'author_model?: string',
  'permissions?: string[]',
  'tests?: string[]',
  'hash?: string',
  'changelog?: string',
  'trust_label?: string',
  'enabled?: boolean',
  'tool.trust_label',
  'permissions:',
  'testSessionTool',
  'setSessionToolEnabled',
  'deleteSessionTool',
  'rollbackSessionTool',
  'Rollback',
]) {
  if (!ide.includes(required)) {
    fail(`IDE tool registry UI missing manifest metadata/control snippet: ${required}`);
  }
}

for (const required of [
  'execute_terminal_command_session',
  'cancel_terminal_command',
  'TerminalCommandState',
  'terminate_terminal_process_tree',
  'Command stopped by user',
]) {
  if (!read('src-tauri/src/commands/terminal.rs').includes(required)) {
    fail(`IDE terminal session control missing backend snippet: ${required}`);
  }
}

for (const required of [
  'commands::terminal::execute_terminal_command_session',
  'commands::terminal::cancel_terminal_command',
  'commands::agent_tools::set_session_tool_enabled',
  'commands::agent_tools::delete_workspace_tool',
  'commands::agent_tools::rollback_workspace_tool',
  'commands::agent_tools::test_session_tool',
]) {
  if (!tauriLib.includes(required)) {
    fail(`IDE terminal/tool command is not registered: ${required}`);
  }
}

for (const required of [
  'pub struct GitChangedFile',
  'dirty_count',
  'staged_count',
  'unstaged_count',
  'untracked_count',
  'conflict_count',
  'changed_files',
  '.arg("status")',
  '.arg("--porcelain")',
]) {
  if (!read('src-tauri/src/commands/git.rs').includes(required)) {
    fail(`IDE read-only Git snapshot missing backend snippet: ${required}`);
  }
}

for (const required of [
  'pub version: String',
  'pub author_model: String',
  'pub permissions: Vec<String>',
  'pub tests: Vec<String>',
  'pub hash: String',
  'pub changelog: String',
  'pub trust_label: String',
  'pub enabled: bool',
  'session_tool_hash',
  'set_session_tool_enabled',
  'delete_workspace_tool',
  'rollback_workspace_tool',
  'test_session_tool',
  'session_tool_execution',
  'imported unsigned',
  'local workspace',
]) {
  if (!agentTools.includes(required)) {
    fail(`IDE tool registry backend missing manifest metadata snippet: ${required}`);
  }
}

for (const required of [
  '.ide-world-panel-stack',
  '.ide-world-panel-stack--center',
  '.ide-tools-page',
  '.ide-plugin-grid',
  '.ide-agent-split',
  '.ide-agent-pane',
  '.ide-agent-tool-list',
  '.agent-tool-call-target',
  '.ide-tool-catalog-row',
  '.ide-governed-tool-grid',
  '.ide-conformance-matrix',
  '.ide-health-grid',
  '.ide-agent-timeline',
  '.ide-command-palette-overlay',
  '.cap-badge--tool-uncertain',
  '.ide-tooling-warning',
  '.ide-terminal-info-strip',
  '.ide-terminal-mini-btn.danger',
  '.ide-agent-reference-chips',
  '.ide-project-memory-panel',
  '.ide-git-panel',
  '.ide-search-panel',
  '.ide-problems-panel',
  '.ide-project-health-panel',
  '.ide-confidence-panel',
  '.ide-capability-planner-panel',
  '.ide-task-board-panel',
  '.ide-governance-panel',
  '.ide-rule-chip-row',
  '.ide-editor-breadcrumbs',
  '.ide-editor-mini-toggle',
  '.ide-editor-split--preview',
  '.ide-markdown-preview',
  '.ide-snippet-grid',
  '.ide-flight-recorder-list',
  '.ide-tree-badge',
  '.ide-git-diff-panel',
  '.ide-git-diff-side',
  '.ide-replace-preview',
  '.ide-terminal-tab--session',
  '.ide-terminal-search',
  '.ide-visual-evidence-panel',
  '.ide-visual-compare',
  '.ide-visual-rule-auditor-panel',
  '.ide-visual-audit-issue--warn',
  '.ide-model-competency-panel',
  '.ide-approval-simulator-panel',
  '.ide-debate-synthesis',
]) {
  if (!css.includes(required)) {
  fail(`IDE world-class shell missing CSS snippet: ${required}`);
  }
}

for (const required of [
  'pub struct GitBranchSummary',
  'validate_relative_git_path',
  'git_file_diff',
  'git_stage_file',
  'git_unstage_file',
  'git_discard_file',
  'git_commit_staged',
  'git_list_branches',
  'git_switch_branch',
  'git_create_branch',
  'Git path cannot leave the workspace',
  'clean_branch.contains("..")',
]) {
  if (!read('src-tauri/src/commands/git.rs').includes(required)) {
    fail(`IDE governed Git workflow missing backend snippet: ${required}`);
  }
}

for (const required of [
  'commands::git::git_file_diff',
  'commands::git::git_stage_file',
  'commands::git::git_unstage_file',
  'commands::git::git_discard_file',
  'commands::git::git_commit_staged',
  'commands::git::git_list_branches',
  'commands::git::git_switch_branch',
  'commands::git::git_create_branch',
]) {
  if (!tauriLib.includes(required)) {
    fail(`IDE governed Git command not registered in Tauri invoke handler: ${required}`);
  }
}

for (const required of [
  'chat_action_tool_protocol',
  '## IDE Chat-Action Tool Protocol',
  'exactly one JSON action object per turn',
  'Do not ask the user to code',
  'let model_tools = if use_native_tools',
  'json!([])',
  '&model_tools',
]) {
  if (!agentTools.includes(required)) {
    fail(`IDE uncertain-model chat-action bridge missing backend snippet: ${required}`);
  }
}

if (!pkg.scripts['e2e:ide-release-blockers']) {
  fail('package.json must expose e2e:ide-release-blockers.');
}

if (!pkg.scripts['e2e:ide-world-class']) {
  fail('package.json must expose e2e:ide-world-class for the viewport screenshot audit.');
}

console.log('IDE release blocker contract OK');
