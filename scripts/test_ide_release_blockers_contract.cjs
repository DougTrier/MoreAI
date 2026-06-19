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
const css = read('src/components/IdeWorkspace.css');
const conductor = read('src-tauri/src/commands/conductor_mode.rs');
const agentTools = read('src-tauri/src/commands/agent_tools.rs');
const agentKernel = read('src-tauri/src/agent_kernel.rs');
const tauriLib = read('src-tauri/src/lib.rs');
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

if (!conductor.includes('ensure_conductor_not_cancelled')
  || !conductor.includes('conductor_cancel_session_id')
  || !conductor.includes('get_or_register(&conductor_cancel_session_id)')) {
  fail('Conductor root sessions must register cancellation checkpoints for Hard Stop.');
}

if (!conductor.includes('parse_conductor_plan(&plan_result.text, &worker_model_ids, &task)')
  || !conductor.includes('Conductor planning did not produce valid worker JSON')) {
  fail('Conductor invalid-plan fallback must include the user task and concrete tool-oriented worker directives.');
}

if (!pkg.scripts['e2e:ide-release-blockers']) {
  fail('package.json must expose e2e:ide-release-blockers.');
}

console.log('IDE release blocker contract OK');
