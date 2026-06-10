const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const libRoot = path.join(root, 'src', 'lib');
const contractPath = path.join(libRoot, 'coeAgentInterruptContract.ts');
const ideWorkspaceSource = fs.readFileSync(path.join(root, 'src', 'components', 'IdeWorkspace.tsx'), 'utf8');
const chatWorkspaceSource = fs.readFileSync(path.join(root, 'src', 'components', 'ChatWorkspace.tsx'), 'utf8');
const agentToolsSource = fs.readFileSync(path.join(root, 'src-tauri', 'src', 'commands', 'agent_tools.rs'), 'utf8');
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

function transpile(source) {
  return ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
}

function loadContract() {
  const mod = { exports: {} };
  const source = fs.readFileSync(contractPath, 'utf8');
  class TestCustomEvent {
    constructor(type, options = {}) {
      this.type = type;
      this.detail = options.detail;
    }
  }
  vm.runInNewContext(transpile(source), {
    module: mod,
    exports: mod.exports,
    console,
    CustomEvent: TestCustomEvent,
    Date,
    window: {
      lastEvent: null,
      dispatchEvent(event) {
        this.lastEvent = event;
      },
    },
  }, { filename: contractPath });
  return mod.exports;
}

const interrupt = loadContract();

const detail = interrupt.createCoeAgentInterruptDetail({
  source: 'test-shortcut',
  target: 'ide-agent',
  reason: 'unit test',
  sessionId: 'agent_123',
  currentPhase: 'Editing files',
  lastAction: 'Writing App.tsx',
});
assert.equal(detail.target, 'ide-agent');
assert.equal(detail.sessionId, 'agent_123');
assert.equal(detail.nextCheckpointOnly, true);
assert.equal(detail.correctionPrompt, 'Stopped. What would you like to change?');
assert.ok(detail.requestedAt.includes('T'));

assert.equal(interrupt.shouldInterruptTarget(detail, 'ide-agent'), true);
assert.equal(interrupt.shouldInterruptTarget(detail, 'chat'), false);
assert.equal(interrupt.shouldInterruptTarget({ target: 'all' }, 'chat'), true);
assert.equal(interrupt.shouldInterruptTarget({ target: 'chat' }, 'coe-turn'), true);
assert.equal(interrupt.shouldInterruptTarget({ target: 'ide-agent' }, 'tool-chain'), true);

assert.equal(interrupt.isAgentInterruptStopError('Agent stopped by user. Click Send again.'), true);
assert.equal(interrupt.isAgentInterruptStopError('request cancelled by interrupt'), true);
assert.equal(interrupt.isAgentInterruptStopError('ordinary model failure'), false);

const checkpoint = {
  sessionId: 'agent_123',
  target: 'ide-agent',
  requestedAt: detail.requestedAt,
  checkpointedAt: '2026-06-07T12:00:00.000Z',
  source: detail.source,
  reason: detail.reason,
  status: 'checkpointed',
  correctionPrompt: detail.correctionPrompt,
  partialMessageCount: 5,
  partialToolCallCount: 3,
  currentPhase: 'Editing files',
  lastAction: 'Writing App.tsx',
};
const checkpointMessage = interrupt.buildAgentInterruptCheckpointMessage(checkpoint);
assert.ok(checkpointMessage.includes('Stopped. What would you like to change?'));
assert.ok(checkpointMessage.includes('Partial work was checkpointed'));

const correctionPrompt = interrupt.buildAgentInterruptCorrectionPrompt('Use the smaller adapter path instead.', checkpoint);
assert.ok(correctionPrompt.includes('INTERRUPT CORRECTION'));
assert.ok(correctionPrompt.includes('Stopped session: agent_123.'));
assert.ok(correctionPrompt.includes('Use the smaller adapter path instead.'));
assert.ok(correctionPrompt.includes('Preserve completed work'));

assert.ok(ideWorkspaceSource.includes('COE_AGENT_INTERRUPT_EVENT'), 'IDE must listen for COE agent interrupt events');
assert.ok(ideWorkspaceSource.includes('COE_PANIC_STOP_EVENT'), 'IDE must honor the global COE panic stop event');
assert.ok(ideWorkspaceSource.includes('data-testid="ide-agent-interrupt"'), 'IDE toolbar must expose a visible interrupt button');
assert.ok(ideWorkspaceSource.includes('Stop / Change Direction'), 'IDE interrupt button must use human-facing wording');
assert.ok(ideWorkspaceSource.includes("event.key === 'Escape'"), 'Escape must map to the interrupt path');
assert.ok(ideWorkspaceSource.includes("event.code === 'Period'"), 'Ctrl+. must map to the interrupt path');
assert.ok(ideWorkspaceSource.includes("invoke('cancel_agent_loop'"), 'IDE interrupt must call the Rust cancel command');
assert.ok(ideWorkspaceSource.includes('markAgentInterruptCheckpoint(sessionId)'), 'IDE must checkpoint interrupted runs');
assert.ok(ideWorkspaceSource.includes('buildAgentInterruptCorrectionPrompt'), 'Next run must receive the correction wrapper');
assert.ok(ideWorkspaceSource.includes('agentContinuationRef.current = ev.payload.messages_json'), 'IDE must preserve backend message snapshots');
assert.ok(ideWorkspaceSource.includes('Stopped. What would you like to change?'), 'IDE must ask for a correction after stop');
assert.ok(ideWorkspaceSource.includes('COE_AGENT_INTERRUPT_CHECKPOINT_EVENT'), 'IDE must publish checkpoint completion');

assert.ok(chatWorkspaceSource.includes('COE_AGENT_INTERRUPT_EVENT'), 'Chat must listen for agent interrupt events');
assert.ok(chatWorkspaceSource.includes('COE_PANIC_STOP_EVENT'), 'Chat must listen for panic stop events');
assert.ok(chatWorkspaceSource.includes("invoke('cancel_prompt'"), 'Chat interrupt must use the existing prompt cancellation path');
assert.ok(chatWorkspaceSource.includes("shouldInterruptTarget(detail, 'coe-turn')"), 'Chat must support long COE turn cancellation');

assert.ok(agentToolsSource.includes('pub async fn cancel_agent_loop'), 'Rust must expose cancel_agent_loop');
assert.ok(agentToolsSource.includes('cancel_registry.cancel(&session_id).await'), 'Rust cancel must signal the registry');
assert.ok(agentToolsSource.includes('"agent:messages_snapshot"'), 'Rust must emit a snapshot before stopping');
assert.ok(agentToolsSource.includes('Agent stopped by user'), 'Rust turn-boundary cancel must be recognizable by the UI');

assert.equal(packageJson.scripts['test:coe-interrupt'], 'node scripts/test_coe_agent_interrupt_contract.cjs');

console.log('COE agent interrupt contract OK (button, shortcut, checkpoint, correction, chat panic stop)');
