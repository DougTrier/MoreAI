const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const libRoot = path.join(root, 'src', 'lib');
const contractPath = path.join(libRoot, 'coeWebViewContract.ts');
const source = fs.readFileSync(contractPath, 'utf8');
const workspaceSource = fs.readFileSync(path.join(root, 'src', 'components', 'AIWebViewWorkspace.tsx'), 'utf8');
const rustSource = fs.readFileSync(path.join(root, 'src-tauri', 'src', 'commands', 'ai_webview.rs'), 'utf8');
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

function transpile(tsSource) {
  return ts.transpileModule(tsSource, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
}

const mod = { exports: {} };
vm.runInNewContext(transpile(source), {
  module: mod,
  exports: mod.exports,
  require,
  console,
  URL,
}, { filename: contractPath });

const {
  COE_WEBVIEW_ACTIONS,
  COE_WEBVIEW_DOCK_ELEMENT_ID,
  COE_WEBVIEW_POP_OUT_CONTRACT,
  buildCoeWebViewDraftFormPrompt,
  buildCoeWebViewNoPermissionMessage,
  buildCoeWebViewSafeSummary,
  buildCoeWebViewSummaryPrompt,
  canCoeActOnWebView,
  canCoeInspectWebView,
  classifyCoeWebViewSensitivity,
  sanitizeCoeWebViewSelectedText,
} = mod.exports;

assert.equal(COE_WEBVIEW_POP_OUT_CONTRACT.context, 'separate_tauri_webview_bridge');
assert.equal(COE_WEBVIEW_POP_OUT_CONTRACT.sameRenderer, false);
assert.equal(COE_WEBVIEW_POP_OUT_CONTRACT.bridgeOwner, 'main_renderer');
assert.equal(COE_WEBVIEW_POP_OUT_CONTRACT.popOutOwner, 'tauri_webview2_window');
assert.equal(COE_WEBVIEW_DOCK_ELEMENT_ID, 'more-ai-coe-webview-dock');

for (const actionId of [
  'webview.ask_state',
  'webview.request_inspect_permission',
  'webview.request_action_permission',
  'webview.summarize_visible_page',
  'webview.guide_visible_page',
  'webview.draft_form_text',
]) {
  assert.ok(COE_WEBVIEW_ACTIONS.some((action) => action.id === actionId), `Missing WebView COE action ${actionId}`);
}

const baseSnapshot = {
  url: 'https://example.com/article',
  title: 'Example Article',
  isLoading: false,
  isHttps: true,
  permissionCeiling: 'read_only',
  controlState: 'user_control',
  browserWindowCreated: true,
  inspectPermission: 'not_requested',
  actionPermission: 'not_requested',
  selectedTextApproved: false,
  selectedText: 'unapproved selected text',
  selectedTextUpdatedAt: null,
  sensitivePage: false,
  sensitiveReason: null,
  lastSummary: null,
  lastNotice: null,
};

assert.equal(canCoeInspectWebView(baseSnapshot).allowed, false);
assert.match(canCoeInspectWebView(baseSnapshot).blockedReason, /Let COE inspect this page/);
assert.equal(canCoeActOnWebView(baseSnapshot).allowed, false);
assert.match(canCoeActOnWebView(baseSnapshot).blockedReason, /Let COE act on this page/);
assert.equal(sanitizeCoeWebViewSelectedText('secret text', false), null);
assert.equal(sanitizeCoeWebViewSelectedText('card 4111111111111111', true), 'card [redacted-card-like-number]');

const inspectApproved = { ...baseSnapshot, inspectPermission: 'approved', selectedTextApproved: true, selectedText: 'approved excerpt' };
assert.equal(canCoeInspectWebView(inspectApproved).allowed, true);
assert.match(buildCoeWebViewSafeSummary(inspectApproved), /approved excerpt/);
assert.match(buildCoeWebViewSummaryPrompt('summarize', inspectApproved, 'Visible paragraph only'), /Do not claim access to hidden DOM/);

const sensitive = classifyCoeWebViewSensitivity('https://example.com/checkout/payment', 'Checkout');
assert.equal(sensitive.sensitive, true);
const sensitiveBlocked = { ...baseSnapshot, url: 'https://example.com/checkout/payment', title: 'Checkout', sensitivePage: true, sensitiveReason: sensitive.reason };
assert.equal(canCoeActOnWebView(sensitiveBlocked).allowed, false);
assert.match(canCoeActOnWebView(sensitiveBlocked).blockedReason, /sensitive page/);
assert.equal(canCoeActOnWebView({ ...sensitiveBlocked, actionPermission: 'approved' }).allowed, true);

assert.match(buildCoeWebViewNoPermissionMessage('inspect'), /URL, title/);
assert.match(buildCoeWebViewDraftFormPrompt('draft a reply', inspectApproved), /Do not type, click, submit, paste, or change/);

assert.ok(workspaceSource.includes('registerCoeSurfaceAdapter'), 'AIWebViewWorkspace must register a COE surface adapter');
assert.ok(workspaceSource.includes('Let COE inspect this page?'), 'AIWebViewWorkspace must show inspect permission prompt');
assert.ok(workspaceSource.includes('Let COE act on this page?'), 'AIWebViewWorkspace must show action permission prompt');
assert.ok(workspaceSource.includes('coe:web_context'), 'AIWebViewWorkspace must emit safe web context events');
assert.ok(workspaceSource.includes('webview_get_page_text'), 'AIWebViewWorkspace must use the approved page-text command');
assert.ok(workspaceSource.includes('webview_execute_script'), 'AIWebViewWorkspace must use a visible guide overlay path');
assert.ok(workspaceSource.includes('AI_WEBVIEW_OPEN_EVENT'), 'AIWebViewWorkspace must listen for DugBee web shortcut open events');
assert.ok(workspaceSource.includes('consumeQueuedAiWebViewOpen'), 'AIWebViewWorkspace must consume queued DugBee web shortcut requests after tab switching');
assert.ok(workspaceSource.includes('webview_navigate'), 'AIWebViewWorkspace must route DugBee web shortcuts through the WebView2 navigation bridge');
assert.ok(workspaceSource.includes('tabId: targetTabId'), 'AIWebViewWorkspace must navigate the selected UI tab, not every tab');
assert.ok(workspaceSource.includes('webview_show_browser'), 'AIWebViewWorkspace must reveal the matching WebView2 window when a tab is selected');
assert.ok(workspaceSource.includes('payload.tab_id ?? activeTabId'), 'AIWebViewWorkspace must apply browser events to the event tab id');

assert.ok(rustSource.includes('more-ai-coe-webview-dock'), 'Rust WebView must inject the mini COE dock into the pop-out');
assert.ok(rustSource.includes('.on_new_window'), 'Rust WebView must intercept target=_blank/window.open requests from the pop-out');
assert.ok(rustSource.includes('NewWindowResponse::Deny'), 'Rust WebView must deny unmanaged extra browser windows after redirecting allowed links');
assert.ok(rustSource.includes('WEBVIEW_TAB_LABEL_PREFIX'), 'Rust WebView must create stable per-tab browser labels');
assert.ok(rustSource.includes('webview_label_for_tab'), 'Rust WebView commands must resolve a window label from the tab id');
assert.ok(rustSource.includes('createTreeWalker'), 'Rust page text extraction must walk visible text nodes');
assert.ok(rustSource.includes('input,textarea,select'), 'Rust page text extraction must exclude form controls');
assert.ok(rustSource.includes('password|passcode|card|cc-|credit|payment|billing|token|secret'), 'Rust inspection must filter sensitive fields');
assert.ok(!rustSource.includes('el.value ||'), 'Rust interactive element extraction must not expose form field values');
assert.equal(packageJson.scripts['test:coe-webview'], 'node scripts/test_coe_webview_contract.cjs');

console.log('COE WebView contract OK (bridge, permissions, sensitive filters, dock, draft-only actions)');
