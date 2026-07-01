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
const chat = read('src/components/ChatWorkspace.tsx');
const chatCss = read('src/components/ChatWorkspace.css');
const videoQuality = read('src/components/VideoQualityPanel.tsx');
const videoQualityCss = read('src/components/VideoQualityPanel.css');
const projectContextPanel = read('src/components/ProjectContextPanel.tsx');
const projectContextCss = read('src/components/ProjectContextPanel.css');
const beeStrip = read('src/components/BeeStrip.tsx');
const coeIde = read('src/lib/coeIdeContract.ts');
const conductor = read('src-tauri/src/commands/conductor_mode.rs');
const agentTools = read('src-tauri/src/commands/agent_tools.rs');
const browser = read('src-tauri/src/commands/browser.rs');
const bitnetServer = read('src-tauri/src/commands/bitnet_server.rs');
const modelsBackend = read('src-tauri/src/commands/models.rs');
const resourceGovernor = read('src-tauri/src/commands/resource_governor.rs');
const gitBackend = read('src-tauri/src/commands/git.rs');
const fileReservation = read('src-tauri/src/commands/file_reservation.rs');
const agentKernel = read('src-tauri/src/agent_kernel.rs');
const tauriLib = read('src-tauri/src/lib.rs');
const governancePack = read('src-tauri/src/commands/governance_pack.rs');
const mock = read('e2e/mock-tauri.ts');
const ideReleaseBlockersSpec = read('e2e/ide-release-blockers.spec.ts');
const ideContractEdgesSpec = read('e2e/ide-contract-edges.spec.ts');
const conductorEventsMigration = read('src-tauri/migrations/0310_conductor_events_audit_repair_types.sql');
const gitPolicyHardeningMigration = read('src-tauri/migrations/0320_git_policy_hardening.sql');
const ideWorkflowGuide = read('docs/IDE_WORKFLOW_SOURCE_CONTROL_GUIDE.md');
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

if (!ide.includes('Manual mode is a hard boundary: never add a fallback model the user did not pick.')
  || !ide.includes("if (ideMode === 'manual') return;")
  || !ide.includes('if (activeIdeModelIds.length > 0) return;')
  || !ide.includes('}, [agentSubMode, ideMode, allModels.length]);')) {
  fail('IDE Manual mode must preserve the exact user-selected model lineup and never auto-add fallback API models on tab switches.');
}

if (/\(ideMode === 'manual' \|\| ideMode === 'conductor'\)\s*&&\s*centerView === 'editor'\s*&&\s*!activeFile[\s\S]*?setCenterView\('agent'\)/.test(ide)
  || !ide.includes("onClick={() => setCenterView('editor')}")
  || !ide.includes("t('idews.noFileActive', 'No File Active')")) {
  fail('IDE Editor must remain available on a blank slate; no file/model state may force users back to Agent mode.');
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

if (!ide.includes('type IdeModelToolRouteKind')
  || !ide.includes('getIdeModelToolRoute')
  || !ide.includes('printed_tool_fallback')
  || !ide.includes('Native Tool Agent')
  || !ide.includes('Printed Tool Fallback')
  || !ide.includes('Guarded Tool Trial')
  || !ide.includes('pickPrimaryToolAgentId')
  || !ide.includes('uses guarded printed JSON tool fallback')
  || !css.includes('.ide-routing-role-chip--printed_tool_fallback')
  || !css.includes('.ide-tooling-summary-card--native_tool_agent')) {
  fail('IDE model routing must distinguish native tool agents, printed JSON fallback, guarded trials, and chat-only companions.');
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

if (!conductor.includes('"conductor:worker_started"')
  || !conductor.includes('"conductor:audit_completed"')
  || !ide.includes('## Conductor Running')
  || !ide.includes('## Conductor Plan')
  || !ide.includes('## Audit Verdict')
  || !ide.includes('Repair pass:')
  || !ide.includes('setOrchestraLiveAssignments(prev => prev.map')
  || !ide.includes('Files changed:')) {
  fail('Conductor/Orchestra must show planning, worker, audit, repair, and changed-file evidence in the visible IDE run.');
}

if (!fileReservation.includes('exclusive_write')
  || !fileReservation.includes('blocked_by_session')
  || !fileReservation.includes('is reserved by another session')
  || !conductor.includes('file-reserved, auditable, and resumable')
  || !conductor.includes('worker_allow_write')
  || !conductor.includes('worker_per_file_confirm')) {
  fail('Multi-agent orchestration must preserve shared-context write safety through file reservations and explicit write permissions.');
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
  || !agentTools.includes('GovernedCommandShellMode')
  || !agentTools.includes('GovernedCommandRunResult')
  || !agentTools.includes('shell_control_refusal')
  || !agentTools.includes('refused_by_policy')
  || !agentTools.includes('exit_code')
  || !agentTools.includes('duration_ms')
  || !agentTools.includes('command_args')
  || !agentTools.includes('shell=\'direct\'')
  || !agentTools.includes('wait_for_agent_cancel(approval_cancel)')) {
  fail('IDE run_command must expose progress, shell modes, structured results, direct args, and Stop-cancellable approval waits.');
}

if (!agentTools.includes('"verify_html_render"')
  || !agentTools.includes('verify_html_render_report')
  || !agentTools.includes('MAX_HTML_VERIFY_BYTES')
  || !agentTools.includes('"canvas_draw_calls"')
  || !agentTools.includes('Canvas tag exists, but no common canvas drawing calls were found.')
  || !agentTools.includes('Static DOM/canvas verification only')) {
  fail('IDE agents must have a read-only HTML/canvas render verification tool before claiming generated UI work rendered.');
}

if (!agentTools.includes('"verify_viewport_screenshot"')
  || !agentTools.includes('normalize_ide_loopback_preview_url')
  || !agentTools.includes('IDE_PREVIEW_BLOCKED_PORTS')
  || !agentTools.includes('verify_viewport_screenshot only opens localhost, 127.0.0.1, or ::1')
  || !agentTools.includes('browser_capture_viewport_proof(')
  || !browser.includes('pub async fn browser_capture_viewport_proof')
  || !browser.includes('execute_action_with_pool')
  || !browser.includes('"screenshot_path"')
  || !browser.includes('browser_screenshots')) {
  fail('IDE agents must have a governed loopback-only viewport screenshot proof tool that returns saved PNG evidence.');
}

if (!ide.includes('activeFileIsHtml')
  || !ide.includes('htmlPreviewDocument')
  || !ide.includes('Preview failed')
  || !ide.includes('sandbox="allow-forms allow-modals allow-pointer-lock allow-popups allow-scripts"')
  || !ide.includes('setLiveFileContent(value)')
  || !css.includes('.ide-html-preview')
  || !css.includes('.ide-html-preview-empty')
  || !css.includes('.ide-html-preview-frame')) {
  fail('IDE editor must provide a sandboxed live HTML preview for agent-created local pages.');
}

if (!ide.includes('LOCAL_PREVIEW_BLOCKED_PORTS')
  || !ide.includes('normalizeLocalPreviewUrl')
  || !ide.includes('Local preview only opens localhost, 127.0.0.1, or ::1')
  || !ide.includes('sandbox="allow-forms allow-modals allow-pointer-lock allow-popups allow-scripts allow-same-origin"')
  || !ide.includes('ide_local_preview_url')
  || !css.includes('.ide-local-preview')
  || !css.includes('.ide-local-preview-input')
  || !css.includes('.ide-local-preview-frame')) {
  fail('IDE local preview must be loopback-only, persisted, and sandboxed for project dev servers.');
}

if (conductor.includes('let worker_req = crate::commands::model_completion::CompletionRequest')) {
  fail('Conductor/Orchestra worker execution must not regress to staged model_completion worker requests.');
}

if (!css.includes('z-index: 2147483600') || !css.includes('max-height: calc(100vh - 32px)')) {
  fail('IDE approval overlay must stay above the app shell and inside the viewport.');
}

if (!projectContextCss.includes('z-index: 2147483500')
  || !projectContextPanel.includes('role="dialog"')
  || !projectContextPanel.includes('aria-modal="true"')
  || !projectContextPanel.includes('aria-label="Close project context panel"')
  || !projectContextPanel.includes('focusableSelector')
  || !projectContextPanel.includes("event.key === 'Escape'")) {
  fail('Project Context panel must stack above app chrome and expose accessible modal focus behavior.');
}

if (!css.includes('.ide-prompt-input-area')
  || !css.includes('max-height: min(48vh, 430px)')
  || !css.includes('overflow-y: auto')
  || !css.includes('.ide-prompt-actions')
  || !css.includes('position: sticky')
  || !css.includes('bottom: 0')) {
  fail('IDE right-panel prompt controls must stay reachable by scrolling the input area and pinning the action row.');
}

if (!ide.includes('ide-start-coding-card')
  || !ide.includes('Choose Local Model')
  || !ide.includes('Choose API Model')
  || !ide.includes('Use Chat Coding')
  || !css.includes('.ide-start-coding-card')
  || !css.includes('.ide-start-coding-actions button:focus-visible')) {
  fail('IDE must expose one central beginner Start Coding path before any model is selected.');
}

if (!mock.includes('__MORE_AI_E2E_IDE_AUDIT__') || !mock.includes('deepseek-v4-flash-openrouter-free')) {
  fail('Playwright no-money IDE audit profile must include DeepSeek/OpenRouter-style rows.');
}

for (const required of [
  '__MORE_AI_E2E_FILE_OPS__',
  'normalizeWorkspaceRelative',
  'recordFileOp',
  'ide-audit-apply-edge-files',
  'ide-audit-apply-overwrite-long-case',
  'ide-audit-package-setup',
  'ide-audit-lifecycle-tools',
  '__MORE_AI_E2E_PROJECT_CONTEXT_PROFILE__',
  'projectContextScanFixture',
  'large-edge',
  'permission-denied folders',
  'feature-${label}.ts',
  'scan_project_files',
  'save_project_context',
  'list_project_context_versions',
  'deactivate_project_context',
  'read_file',
  'write_file_content',
  'rename_file',
  'delete_file',
  'copy_file',
  'move_file',
]) {
  if (!mock.includes(required)) {
    fail(`IDE no-money mock missing edge file operation coverage: ${required}`);
  }
}

for (const required of [
  'Start Coding',
  'ide-audit-apply-edge-files',
  'ide-audit-apply-overwrite-long-case',
  'ide-audit-lifecycle-tools',
  'nested paths, spaces, separators, and Unicode names',
  'overwrite, long path, and case-only path proposals',
  'package.json creation',
  'read, update, copy, move, rename, and delete tool calls',
  'scans, approves, histories, and deactivates Project Context',
  'handles Project Context empty and large edge scan profiles safely',
  'No project context files found',
  '68 files found',
  'linked-outside.md',
  'secret-permission-denied.md',
  'keeps Project Context keyboard focus inside the modal drawer',
  'fileTreeRenderMs',
  'projectContextScanMs',
  '__MORE_AI_E2E_FILE_OPS__',
  'lifecycle renamed.md',
  'permission combinations',
  'ide-performance-signals.json',
]) {
  if (!ideContractEdgesSpec.includes(required)) {
    fail(`IDE edge Playwright contract missing proof snippet: ${required}`);
  }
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

for (const required of [
  '__MORE_AI_E2E_RESOURCE_STRESS__',
  '__MORE_AI_E2E_RESOURCE_STRESS_COUNT__',
  '__MORE_AI_E2E_PROJECT_CONTEXT_STRESS_ACTIVE__',
  '__MORE_AI_E2E_PROJECT_CONTEXT_STRESS_COUNT__',
  'E2E stress: CPU, context scanner, and local model execution are under load.',
]) {
  if (!mock.includes(required)) {
    fail(`IDE no-money mock missing under-load Hard Stop stress hook: ${required}`);
  }
}

for (const required of [
  'Hard Stop stays responsive during resource and Project Context stress',
  '[ide-stress-load]',
  'scan_project_files',
  'get_live_resource_snapshot',
  '__MORE_AI_E2E_PROJECT_CONTEXT_STRESS_ACTIVE__',
  'kernel_cancel_all_sessions',
  'cancel_agent_loop',
]) {
  if (!ideReleaseBlockersSpec.includes(required)) {
    fail(`IDE release blockers missing under-load Hard Stop proof: ${required}`);
  }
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

if (!gitBackend.includes('pub fn git_tool_availability')
  || !gitBackend.includes('pub fn git_remote_status')
  || !gitBackend.includes('pub fn git_set_remote')
  || !gitBackend.includes('pub fn git_push_preflight')
  || !gitBackend.includes('pub fn git_fetch_remote')
  || !gitBackend.includes('pub fn git_pull_current')
  || !gitBackend.includes('pub fn git_push_current')
  || !gitBackend.includes('validate_remote_url')
  || !gitBackend.includes('push_preflight_for')
  || !gitBackend.includes('keys.db')
  || !gitBackend.includes('oversized_paths')
  || !gitBackend.includes('credential.helper')
  || !gitBackend.includes('github_personal_access_token')
  || !gitBackend.includes('git_store_github_token')
  || !gitBackend.includes('git_clear_github_token')
  || !gitBackend.includes('git_create_github_pull_request')
  || !gitBackend.includes('key_store::store_key')
  || !gitBackend.includes('key_store::retrieve_key')
  || !gitBackend.includes('api.github.com/repos')
  || !tauriLib.includes('commands::git::git_push_current')
  || !tauriLib.includes('commands::git::git_create_github_pull_request')) {
  fail('Source Control must expose registered GitHub remote status/setup/fetch/pull/push commands with push preflight and credential-tool detection.');
}

if (!ide.includes('interface GitRemoteStatus')
  || !ide.includes('interface GitToolAvailability')
  || !ide.includes('interface GitPushPreflight')
  || !ide.includes('interface GitHubTokenStatus')
  || !ide.includes('interface GitHubPullRequestResult')
  || !ide.includes("invoke<GitRemoteStatus>('git_remote_status'")
  || !ide.includes("invoke<GitPushPreflight>('git_push_preflight'")
  || !ide.includes("invoke<string>('git_push_current'")
  || !ide.includes("invoke<GitHubTokenStatus>('git_github_token_status'")
  || !ide.includes("invoke<GitHubPullRequestResult>('git_create_github_pull_request'")
  || !ide.includes('getGitHubPullRequestUrl')
  || !ide.includes('openGitHubPullRequest')
  || !ide.includes('GitHub token for pull request creation')
  || !ide.includes('Save Token')
  || !ide.includes('Clear Token')
  || !ide.includes('Create PR')
  || !ide.includes("invoke('open_external_url', { url })")
  || !ide.includes('Remote / GitHub')
  || !ide.includes('Push preflight clean')
  || !ide.includes('Save Remote')
  || !ide.includes('Pull FF')
  || !ide.includes('Open PR')
  || !css.includes('.ide-git-remote-card')
  || !css.includes('.ide-github-pr-card')
  || !css.includes('.ide-github-pr-body')
  || !css.includes('.ide-git-preflight-panel')) {
  fail('Source Control UI must show GitHub remote setup/status, Fetch/Pull/Push controls, and visible push preflight results.');
}

for (const required of [
  "__MORE_AI_E2E_GITHUB_TOKEN_CONFIGURED__",
  "case 'git_tool_availability':",
  "case 'git_remote_status':",
  "case 'git_push_preflight':",
  "case 'git_github_token_status':",
  "case 'git_store_github_token':",
  "case 'git_clear_github_token':",
  "case 'git_create_github_pull_request':",
  "case 'open_external_url':",
  'https://github.com/DougTrier/MoreAI/pull/999',
]) {
  if (!mock.includes(required)) {
    fail(`IDE no-money mock missing Source Control/GitHub command coverage: ${required}`);
  }
}

if (!ide.includes('ide-prompt-input-area--rail-handoff')
  || !ide.includes('ide-center-prompt-handoff')
  || !ide.includes('Prompt in center')
  || !ide.includes('Open Chat Coding')
  || !ide.includes('Open Agent Console')
  || !ide.includes('Agent Mode prompt')
  || !ide.includes('Chat Coding prompt')
  || !ide.includes('Conductor prompt')
  || !ide.includes('Tool agents can read files, run approved commands, write files, and verify work.')
  || !ide.includes('Chat Coding drafts answers and proposed file changes')
  || !ide.includes('Agent Mode prompt for workspace tool execution')
  || !ide.includes('Chat Coding prompt for draft code assistance')
  || !ide.includes('Conductor prompt for orchestrated IDE work')
  || !ide.includes('Send Conductor prompt for orchestrated IDE work')
  || !ide.includes('Run Agent Mode with workspace tools')
  || !ide.includes('Apply pending file')
  || !ide.includes('Apply all ${unapplied.length} pending file writes')
  || !ide.includes('Open a local folder as the IDE workspace')
  || !ide.includes('Enable Plan First before Agent Mode execution')
  || !ide.includes('Add current file to the Chat Coding context')
  || !ide.includes('aria-label="Close local model picker"')
  || !ide.includes('aria-label="Close online API model picker"')
  || !ide.includes('aria-label="Close OpenRouter model picker"')
  || !ide.includes('aria-label="Dismiss COE IDE notice"')
  || !ide.includes('aria-label="Close orchestration help"')
  || !ide.includes('aria-label="Dismiss repeated-read warning"')
  || !ide.includes('aria-label="Dismiss focus-divergence warning"')
  || !css.includes('.ide-prompt-input-area--rail-handoff .ide-prompt-textarea')
  || !css.includes('.ide-prompt-input-area--rail-handoff .ide-prompt-actions')
  || !css.includes('.ide-prompt-field__label')
  || !css.includes('.ide-prompt-field__hint')
  || !css.includes('.ide-btn-primary:disabled')
  || !css.includes('.ide-btn-primary:focus-visible')
  || !css.includes('.ide-btn-apply-all:hover:not(:disabled)')
  || !css.includes('.ide-persona-select:focus-visible')) {
  fail('IDE prompts and core controls must be centered, mode-labeled, keyboard-visible, and visually distinct from global COE/DugBee command bars.');
}

if (!chat.includes('const swarmPopoverRef = useRef<HTMLDivElement>(null)')
  || !chat.includes('swarmPopoverRef.current?.contains(t)')
  || !chat.includes("if (e.key !== 'Escape') return;")
  || !chat.includes('aria-label="Open local model picker"')
  || !chat.includes('aria-label="Open online API model picker"')
  || !chat.includes('aria-label="Open OpenRouter model picker"')
  || !chat.includes('aria-label="Open peer model picker"')
  || !chat.includes('aria-label="Open saved swarm picker"')
  || !chat.includes('role="dialog" aria-label="Local model picker"')
  || !chat.includes('role="dialog"')
  || !chat.includes('aria-label="Online API model picker"')
  || !chat.includes('role="dialog" aria-label="OpenRouter model picker"')
  || !chat.includes('aria-label="Peer model picker"')
  || !chat.includes('role="menu" aria-label="Saved swarm presets"')
  || !chat.includes('aria-label={`Load swarm preset ${s.name}`}')
  || !chat.includes('aria-label={`Delete swarm preset ${s.name}`}')
  || !chat.includes('aria-label={`Decrease ${m.display_name} instance count`}')
  || !chat.includes('aria-label={`Increase ${m.display_name} instance count`}')
  || !chat.includes('aria-label={`Remove ${m.display_name} from chat`}')
  || !chat.includes('aria-label="Dismiss context trim notice"')
  || !chat.includes('aria-label="Dismiss attachment warning"')
  || !chat.includes('aria-label={`Remove attachment ${att.name}`}')
  || !chat.includes('aria-label="Close clarity check"')
  || !chat.includes('aria-label={`Dismiss context warning for ${alert.model_name}`}')
  || !chatCss.includes('.model-bar-btn:focus-visible')
  || !chatCss.includes('.model-select-panel-close:focus-visible')
  || !chatCss.includes('.model-swarm-menu-btn:focus-visible')
  || !chatCss.includes('.model-pill-inst-btn:focus-visible')
  || !chatCss.includes('.attachment-remove:focus-visible')
  || !chatCss.includes('.cpp-ctx-toast__dismiss:focus-visible')
  || !videoQuality.includes('role="dialog"')
  || !videoQuality.includes('aria-label={`${profile.displayName} video quality settings`}')
  || !videoQuality.includes("document.addEventListener('keydown', keyHandler)")
  || !videoQuality.includes('type="button" className="vqp-pro-toggle"')
  || !videoQuality.includes('aria-expanded={displayState.proExpanded}')
  || !videoQuality.includes("aria-label={t('vidqual.close', 'Close')}")
  || !videoQualityCss.includes('.vqp-panel .vqp-pro-toggle:focus-visible')
  || !videoQualityCss.includes('.vqp-panel .vqp-pro-reset:focus-visible')) {
  fail('Chat and media picker controls must expose keyboard-close behavior, screen-reader labels, dialog/menu roles, and visible focus rings.');
}

if (!agentTools.includes('"media_capability_status"')
  || !agentTools.includes('media_capability_status_report')
  || !agentTools.includes('native_ai_image_generation')
  || !agentTools.includes('not_exposed_to_ide_agent_loop')
  || !agentTools.includes('procedural_image_assets')
  || !agentTools.includes('"verify_image_file"')
  || !agentTools.includes('verify_image_file_report')
  || !agentTools.includes('Media truth rule: procedural SVG/canvas/HTML/script output is not AI image generation')
  || !agentTools.includes('ai_image_generation_verified')
  || !agentTools.includes('preview_supported_in_ide')
  || !agentTools.includes('does not prove native AI image generation')
  || !agentTools.includes('Only claim photorealistic/native AI image generation when a real image-generation tool or model source is available')) {
  fail('IDE agents must expose image metadata verification and must distinguish procedural/script assets from native AI image generation.');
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

const writeDenylistMatch = agentTools.match(/const WRITE_DENYLIST:[\s\S]*?\];/);
if (!writeDenylistMatch) {
  fail('IDE agent protected write denylist must remain explicit and auditable.');
}
const writeDenylist = writeDenylistMatch[0];
for (const normalProjectFile of ['"package.json"', '"Cargo.toml"', '"pyproject.toml"', '"requirements.txt"']) {
  if (writeDenylist.includes(normalProjectFile)) {
    fail(`${normalProjectFile} must not be hard-blocked by IDE governance; normal project manifests must be editable.`);
  }
}
for (const protectedFile of ['".env"', '"keys.db"', '"more_ai.db"', '"governance/"', '"src-tauri/tauri.conf.json"']) {
  if (!writeDenylist.includes(protectedFile)) {
    fail(`${protectedFile} must remain protected from IDE agent writes.`);
  }
}
for (const lifecycleTool of ['"rename_file"', '"move_file"', '"copy_file"', '"delete_file"', '"create_folder"', '"delete_folder"']) {
  if (!agentTools.includes(lifecycleTool)) {
    fail(`IDE agent tool schema must expose native file lifecycle tool ${lifecycleTool}.`);
  }
}
if (!agentTools.includes('check_agent_write_path("write_file", rel)')
  || !agentTools.includes('check_agent_write_path("move_file", to_path)')
  || !agentTools.includes('is_environment_probe_command(command, &["cargo", "npm", "pnpm", "yarn"])')
  || !agentTools.includes('fn git_command() -> std::process::Command')
  || !agentTools.includes('C:\\Program Files\\Git\\cmd\\git.exe')) {
  fail('IDE agent must allow normal manifests, safe version probes, lifecycle tools, and common Windows Git executable resolution.');
}
if (!agentTools.includes('let confirm_file_operation = (tool_name == "write_file" && per_file_confirm)')
  || !agentTools.includes('matches!(tool_name.as_str(), "delete_file" | "delete_folder")')
  || !agentTools.includes('Confirm {tool_name} for')) {
  fail('Destructive IDE delete tools must require the existing write-confirm surface even when normal writes are auto-approved.');
}

if (!agentTools.includes('build_agent_startup_capability_packet')
  || !agentTools.includes('## Startup Capability Packet')
  || !agentTools.includes('Always-available tools: list_dir, read_file, grep')
  || !agentTools.includes('Rolling context rule:')
  || !agentTools.includes('agent_note or update_project_memory')
  || !agentTools.includes('max_context_tokens, effective_context_tokens')) {
  fail('IDE agents must start with explicit tool, permission, context-window, and rolling-context instructions.');
}

if (!agentTools.includes('build_rolling_context_checkpoint_note')
  || !agentTools.includes('persist_rolling_context_checkpoint')
  || !agentTools.includes('agent:rolling_context_checkpoint')
  || !agentTools.includes('rolling_context_checkpoints.md')
  || !agentTools.includes('store_working_memory_typed(&session_id, &note, "checkpoint")')
  || !agentTools.includes('[ROLLING CONTEXT CHECKPOINT]')
  || !agentTools.includes('"checkpoint_saved": true')) {
  fail('IDE rolling-context pruning must save durable project-memory/file checkpoints and surface checkpoint activity.');
}

if (!agentTools.includes('model_id: event_model_id.clone()')
  || !agentTools.includes('model_name: event_model_name.clone()')
  || !agentTools.includes('model_id: model_name.to_string()')
  || !ide.includes('modelName: eventModelName')
  || !ide.includes('agent-tool-call-model')
  || !ide.includes('Model: ${tc.modelName')
  || !css.includes('.agent-tool-call-model')) {
  fail('IDE agent events and UI must identify which model produced assistant text, tool calls, failures, and exports.');
}

if (!bitnetServer.includes('bitnet:launch_profile')
  || !bitnetServer.includes('build_llama_cpp_launch_profile')
  || !bitnetServer.includes('LLAMA_CPP_LOAD_PREFERENCE_KEY')
  || !bitnetServer.includes('LLAMA_CPP_GPU_OFFLOAD_LAYERS')
  || !ide.includes('LLAMA_CPP_LOAD_PREFERENCE_OPTIONS')
  || !ide.includes('ide-resource-summary')
  || !ide.includes('Model Resources')
  || !ide.includes('Loaded on')
  || !ide.includes('Unknown until loaded')
  || !ide.includes('VRAM: unknown until loaded')
  || !ide.includes('Speed: not measured')
  || !ide.includes('Warning: this is a &gt;8B model running CPU-only')
  || !css.includes('.ide-resource-summary')
  || !css.includes('.ide-resource-card__warning')) {
  fail('IDE must show selected model runtime, load lane, context, VRAM evidence, load preference, and CPU-only warnings.');
}

if (!resourceGovernor.includes('get_live_resource_snapshot')
  || !resourceGovernor.includes('read_gpu_info')
  || !resourceGovernor.includes('vram_available_mb')
  || !tauriLib.includes('commands::resource_governor::get_live_resource_snapshot')
  || !ide.includes('IdeResourceSnapshot')
  || !ide.includes("invoke<IdeResourceSnapshot>('get_live_resource_snapshot')")
  || !ide.includes('ide-resource-live-snapshot')
  || !ide.includes('Live System Load')
  || !ide.includes('High pressure')
  || !ide.includes('Stop or reduce local workers')
  || !css.includes('.ide-resource-system')
  || !css.includes('.ide-resource-system--warn')) {
  fail('IDE must show live CPU/RAM/VRAM pressure from a registered non-persistent resource snapshot command.');
}

if (!modelsBackend.includes('set_model_context_override')
  || !modelsBackend.includes('effective_context_tokens')
  || !modelsBackend.includes('context_safety_margin_pct')
  || !modelsBackend.includes('Provide both context window and safe budget')
  || !modelsBackend.includes('app.emit("models:updated"')
  || !tauriLib.includes('commands::models::set_model_context_override')
  || !ide.includes('IdeContextOverrideDraft')
  || !ide.includes('handleSaveModelContextOverride')
  || !ide.includes("invoke('set_model_context_override'")
  || !ide.includes('data-testid="ide-context-override"')
  || !ide.includes('Agent startup packet uses this on the next run.')
  || !css.includes('.ide-context-override')
  || !css.includes('.ide-context-override__error')) {
  fail('IDE selected-model cards must be able to save/reset per-model context windows that feed the next agent startup packet.');
}

if (!ide.includes('formatAgentTokensPerSecond')
  || !ide.includes('getIdeContextBudgetForModels')
  || !ide.includes('agentContextTokensUsed')
  || !ide.includes('agentContextUsageLabel')
  || !ide.includes('Rolling context budget consumption uses observed input/output tokens')
  || !css.includes('.ide-agent-stats-speed')
  || !css.includes('.ide-agent-stats-context')
  || !css.includes('.ide-agent-stats-context--danger')) {
  fail('IDE agent stats must show per-run output token speed and rolling context budget consumption.');
}

if (!agentTools.includes('time_to_first_token_ms')
  || !agentTools.includes('provider_context_tokens')
  || !agentTools.includes('duration_ms: elapsed_millis_u64(turn_started_at)')
  || !ide.includes('formatAgentLatencyMs')
  || !ide.includes('formatAgentProviderContext')
  || !ide.includes('agentLastTtftMs')
  || !ide.includes('agentProviderContextTokens')
  || !ide.includes('Provider-reported active prompt/context tokens')
  || !css.includes('.ide-agent-stats-ttft')
  || !css.includes('.ide-agent-stats-provider-context')) {
  fail('IDE agent stats must show true TTFT and provider-reported active context tokens when runtimes expose them.');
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
  "new Set(['not_installed', 'missing', 'unavailable'])",
  "new Set(['unsupported', 'not_applicable'])",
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
  "rightTab === 'ai' && centerView === 'editor' && String(ideMode) !== 'manual' && <div className=\"ide-prompt-input-area ide-prompt-input-area--rail-handoff\"",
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
  'git_install_status',
  'git_init_repo',
  'git_get_local_identity',
  'git_set_local_identity',
  'git_ensure_starter_gitignore',
  'git_create_local_backup_commit',
  'initializeGitRepository',
  'ensureStarterGitignore',
  'createLocalBackupCommit',
  'Install Git…',
  'gitInstallApprovalOpen',
  'gitInstallRunning',
  'Allow & Install',
  'winget install --id Git.Git -e --source winget',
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
  'pub struct GitInstallStatus',
  'pub struct GitIdentity',
  'common_git_paths',
  'resolve_git_executable',
  'git_command',
  'C:\\Program Files\\Git\\cmd\\git.exe',
  'Git is not installed',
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
  '.ide-git-setup-card',
  '.ide-git-setup-card--ready',
  '.ide-git-setup-card--missing',
  '.ide-git-setup-actions',
  '.ide-git-setup-controls',
  '.ide-git-identity-controls',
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
  'git_install_status',
  'git_init_repo',
  'git_get_local_identity',
  'git_set_local_identity',
  'git_ensure_starter_gitignore',
  'git_create_local_backup_commit',
  'STARTER_GITIGNORE_ENTRIES',
  '.more_ai/',
  'keys.db',
  'ensure_local_identity',
  'git_list_branches',
  'git_switch_branch',
  'git_create_branch',
  'Git path cannot leave the workspace',
  'clean_branch.contains("..")',
]) {
  if (!gitBackend.includes(required)) {
    fail(`IDE governed Git workflow missing backend snippet: ${required}`);
  }
}

const commitAiChanges = gitBackend.slice(
  gitBackend.indexOf('pub fn commit_ai_changes'),
  gitBackend.indexOf('pub fn commit_ai_changes') + 900,
);
if (!commitAiChanges.includes('commit_ai_changes is disabled')
  || commitAiChanges.includes('.arg("commit")')
  || commitAiChanges.includes('.arg("add")')) {
  fail('Legacy commit_ai_changes must stay disabled so agents cannot bypass Source Control or governed run_command approval.');
}

if (!agentTools.includes('SOURCE_CONTROL_MUTATING_GIT_SUBCOMMANDS')
  || !agentTools.includes('git_source_control_mutation_reason')
  || !agentTools.includes('git_source_control_mutation_reason(&cmd_lower)')
  || !agentTools.includes('Use run_command or the Source Control tab so More AI can show the exact source-control approval prompt')) {
  fail('run_command and session tools must hard-gate mutating Git commands before DB policy rows can weaken them.');
}

if (!gitPolicyHardeningMigration.includes("UPDATE agent_command_policies")
  || !gitPolicyHardeningMigration.includes("policy-allow-git-all")
  || !gitPolicyHardeningMigration.includes("require_approval")) {
  fail('Migration 0320 must harden the broad Git policy row to require approval.');
}

if (!agentTools.includes('format_lsp_unavailable_fallback')
  || !agentTools.includes('plain_js_symbol_fallback')
  || !agentTools.includes('python_symbol_fallback')
  || !agentTools.includes('static_html_symbol_fallback')
  || !agentTools.includes('Fallback outline preview')
  || !agentTools.includes('to find definitions/references across plain JS, Python, or static HTML')
  || !agentTools.includes('html_attr_value(t, "id")')
  || !agentTools.includes('document.addEventListener(')
  || !agentTools.includes('"html" | "htm"')) {
  fail('IDE LSP tools must fall back to symbol-aware outline/grep guidance for plain JS, Python, and static HTML.');
}

for (const required of [
  'commands::git::git_file_diff',
  'commands::git::git_stage_file',
  'commands::git::git_unstage_file',
  'commands::git::git_discard_file',
  'commands::git::git_commit_staged',
  'commands::git::git_install_status',
  'commands::git::git_init_repo',
  'commands::git::git_get_local_identity',
  'commands::git::git_set_local_identity',
  'commands::git::git_ensure_starter_gitignore',
  'commands::git::git_create_local_backup_commit',
  'commands::git::git_list_branches',
  'commands::git::git_switch_branch',
  'commands::git::git_create_branch',
]) {
  if (!tauriLib.includes(required)) {
    fail(`IDE governed Git command not registered in Tauri invoke handler: ${required}`);
  }
}

if (!agentTools.includes('"verify_html_render" =>') || !agentTools.includes('verify_html_render_report(workspace_path, rel)')) {
  fail('verify_html_render tool must be dispatched in execute_tool and must call verify_html_render_report.');
}

if (!agentTools.includes('"verify_viewport_screenshot" =>') || !agentTools.includes('normalize_ide_loopback_preview_url(raw_url)?')) {
  fail('verify_viewport_screenshot tool must be dispatched in execute_tool and must validate the URL before opening a browser.');
}

if (!agentTools.includes('fn verify_html_render_report(workspace_path: &str, rel: &str)')) {
  fail('verify_html_render_report function must exist as a named standalone function with the expected signature.');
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

if (!pkg.scripts['e2e:ide-contract-edges']) {
  fail('package.json must expose e2e:ide-contract-edges for path/lifecycle/permission/performance IDE coverage.');
}

for (const required of [
  'Beginner Start Coding path',
  'Chat Coding is draft-only',
  'Agent Mode executes governed IDE tools',
  'Apply File behavior and workspace path safety',
  'Native Tool Agent',
  'Printed Tool Fallback',
  'Guarded Tool Trial',
  'Chat Coding Companion',
  'Source Control and GitHub setup',
  'Optional GitHub tokens are stored only in encrypted `keys.db`',
  'Command execution guardrails',
  'direct executable',
  'PowerShell',
  'CMD',
  'Local preview limitations and permissions',
  'loopback-only',
  'Context window and rolling context',
  'Live resource badges and load preference',
  'Auto, GPU, CPU, Hybrid, or Low Memory',
]) {
  if (!ideWorkflowGuide.includes(required)) {
    fail(`IDE workflow/source-control guide missing documented contract: ${required}`);
  }
}

console.log('IDE release blocker contract OK');
