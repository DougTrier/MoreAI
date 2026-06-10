import type { CoeSurfaceAction, CoeSurfacePermissionMode } from './coeSurfaceContract';

export type CoeWebViewBridgeContext = 'separate_tauri_webview_bridge';
export type CoeWebViewPermissionState = 'not_requested' | 'approved' | 'revoked';

export interface CoeWebViewPopOutContract {
  context: CoeWebViewBridgeContext;
  sameRenderer: false;
  hasDirectReactState: false;
  bridgeOwner: 'main_renderer';
  popOutOwner: 'tauri_webview2_window';
  dockElementId: string;
  description: string;
}

export interface CoeWebViewSnapshot {
  url: string;
  title: string;
  isLoading: boolean;
  isHttps: boolean;
  permissionCeiling: string;
  controlState: string;
  browserWindowCreated: boolean;
  inspectPermission: CoeWebViewPermissionState;
  actionPermission: CoeWebViewPermissionState;
  selectedTextApproved: boolean;
  selectedText: string;
  selectedTextUpdatedAt: string | null;
  sensitivePage: boolean;
  sensitiveReason: string | null;
  lastSummary: string | null;
  lastNotice: string | null;
}

export type CoeWebViewActionKind =
  | 'ask_web_state'
  | 'request_inspect_permission'
  | 'request_action_permission'
  | 'summarize_visible_page'
  | 'guide_visible_page'
  | 'draft_form_text';

export interface CoeWebViewActionPolicy {
  allowed: boolean;
  needsPermission: boolean;
  blockedReason: string | null;
  mode: CoeSurfacePermissionMode;
}

export const COE_WEBVIEW_DOCK_ELEMENT_ID = 'more-ai-coe-webview-dock';

export const COE_WEBVIEW_POP_OUT_CONTRACT: CoeWebViewPopOutContract = {
  context: 'separate_tauri_webview_bridge',
  sameRenderer: false,
  hasDirectReactState: false,
  bridgeOwner: 'main_renderer',
  popOutOwner: 'tauri_webview2_window',
  dockElementId: COE_WEBVIEW_DOCK_ELEMENT_ID,
  description: 'The pop-out WebView is a separate Tauri WebView2 window. COE permissions, context, and actions are owned by the main React renderer and exposed through an explicit bridge/dock contract.',
};

export const COE_WEBVIEW_ACTIONS: CoeSurfaceAction[] = [
  {
    id: 'webview.ask_state',
    label: 'Ask about AI WebView',
    description: 'Answer questions from safe browser state: URL, title, loading state, permission state, and user-approved selected text.',
    mode: 'ask',
    safety: 'ask',
    humanAliases: ['what page am i on', 'what is open in the browser', 'what is this web page'],
  },
  {
    id: 'webview.request_inspect_permission',
    label: 'Ask to inspect page',
    description: 'Show the explicit "Let COE inspect this page?" approval prompt before reading visible page text.',
    mode: 'guide',
    safety: 'guide',
    humanAliases: ['inspect this page', 'read this page', 'let coe see the page'],
  },
  {
    id: 'webview.request_action_permission',
    label: 'Ask to act on page',
    description: 'Show the separate explicit "Let COE act on this page?" approval prompt before any click, type, or navigation action.',
    mode: 'do',
    safety: 'do_confirm',
    requiresConfirmation: true,
    humanAliases: ['click this page', 'act on the page', 'fill the web form'],
  },
  {
    id: 'webview.summarize_visible_page',
    label: 'Summarize visible page',
    description: 'Summarize visible page text only after inspect permission is approved. Hidden DOM and private form fields are excluded.',
    mode: 'guide',
    safety: 'guide',
    humanAliases: ['summarize this page', 'what does this webpage say', 'read the page'],
  },
  {
    id: 'webview.guide_visible_page',
    label: 'Guide on web page',
    description: 'Show safe pointer/highlight overlays that guide the user without clicking or typing for them.',
    mode: 'guide',
    safety: 'guide',
    humanAliases: ['show me where on this page', 'point to it', 'guide me on this website'],
  },
  {
    id: 'webview.draft_form_text',
    label: 'Draft form text',
    description: 'Draft form text in More AI only. COE must not type into the web page until the user confirms and action permission is approved.',
    mode: 'draft',
    safety: 'draft',
    requiresConfirmation: true,
    humanAliases: ['write text for this form', 'draft a reply for this website', 'help fill this form'],
  },
];

const SENSITIVE_HOST_PATTERNS = [
  /\bbank\b/i,
  /\bpaypal\b/i,
  /\bstripe\b/i,
  /\bcheckout\b/i,
  /\bbilling\b/i,
  /\bwallet\b/i,
  /\bcredit\b/i,
  /\bmedical\b/i,
  /\bhealth\b/i,
  /\bmail\b/i,
  /\baccount\b/i,
];

const SENSITIVE_PATH_PATTERNS = [
  /\/login\b/i,
  /\/signin\b/i,
  /\/sign-in\b/i,
  /\/account\b/i,
  /\/checkout\b/i,
  /\/cart\b/i,
  /\/payment\b/i,
  /\/billing\b/i,
  /\/wallet\b/i,
  /\/password\b/i,
  /\/settings\b/i,
  /\/profile\b/i,
];

function clean(value: string | null | undefined): string {
  return (value ?? '').trim();
}

function clip(value: string, max = 1200): string {
  const text = clean(value);
  return text.length > max ? `${text.slice(0, max - 1)}...` : text;
}

function hostnameAndPath(url: string): { host: string; path: string } {
  try {
    const parsed = new URL(url);
    return { host: parsed.hostname, path: `${parsed.pathname}${parsed.search}` };
  } catch {
    return { host: '', path: url };
  }
}

export function classifyCoeWebViewSensitivity(url: string, title = ''): { sensitive: boolean; reason: string | null } {
  const target = clean(url);
  if (!target) return { sensitive: false, reason: null };
  const { host, path } = hostnameAndPath(target);
  const titleText = clean(title);
  if (SENSITIVE_HOST_PATTERNS.some((pattern) => pattern.test(host))) {
    return { sensitive: true, reason: 'The host looks like an account, payment, mail, banking, or health surface.' };
  }
  if (SENSITIVE_PATH_PATTERNS.some((pattern) => pattern.test(path))) {
    return { sensitive: true, reason: 'The URL path looks like login, account, checkout, payment, billing, password, settings, or profile.' };
  }
  if (/\b(password|payment|billing|checkout|credit card|account settings|sign in|login)\b/i.test(titleText)) {
    return { sensitive: true, reason: 'The page title looks sensitive.' };
  }
  return { sensitive: false, reason: null };
}

export function sanitizeCoeWebViewSelectedText(text: string, approved: boolean, max = 1600): string | null {
  if (!approved) return null;
  const cleaned = clean(text)
    .replace(/\b\d{13,19}\b/g, '[redacted-card-like-number]')
    .replace(/\b\d{3}-\d{2}-\d{4}\b/g, '[redacted-ssn-like-number]');
  return cleaned ? clip(cleaned, max) : null;
}

export function canCoeInspectWebView(snapshot: CoeWebViewSnapshot): CoeWebViewActionPolicy {
  if (snapshot.inspectPermission !== 'approved') {
    return {
      allowed: false,
      needsPermission: true,
      blockedReason: 'COE needs explicit inspect approval first: "Let COE inspect this page?"',
      mode: 'guide',
    };
  }
  return { allowed: true, needsPermission: false, blockedReason: null, mode: 'guide' };
}

export function canCoeActOnWebView(snapshot: CoeWebViewSnapshot): CoeWebViewActionPolicy {
  if (snapshot.actionPermission !== 'approved') {
    return {
      allowed: false,
      needsPermission: true,
      blockedReason: snapshot.sensitivePage
        ? `COE action is blocked on this sensitive page until the user explicitly approves: "Let COE act on this page?" ${snapshot.sensitiveReason ?? ''}`.trim()
        : 'COE needs separate action approval first: "Let COE act on this page?"',
      mode: 'do',
    };
  }
  return { allowed: true, needsPermission: false, blockedReason: null, mode: 'do' };
}

export function coeWebViewPolicyForAction(kind: CoeWebViewActionKind, snapshot: CoeWebViewSnapshot): CoeWebViewActionPolicy {
  if (kind === 'ask_web_state' || kind === 'request_inspect_permission') {
    return { allowed: true, needsPermission: false, blockedReason: null, mode: kind === 'ask_web_state' ? 'ask' : 'guide' };
  }
  if (kind === 'summarize_visible_page' || kind === 'guide_visible_page') return canCoeInspectWebView(snapshot);
  if (kind === 'draft_form_text') {
    return {
      allowed: true,
      needsPermission: false,
      blockedReason: null,
      mode: 'draft',
    };
  }
  return canCoeActOnWebView(snapshot);
}

export function buildCoeWebViewSafeSummary(snapshot: CoeWebViewSnapshot): string {
  const selection = sanitizeCoeWebViewSelectedText(snapshot.selectedText, snapshot.selectedTextApproved);
  const inspect = snapshot.inspectPermission === 'approved'
    ? 'Inspect permission approved for visible page text only.'
    : 'Inspect permission not approved; COE may use URL, title, navigation state, and UI chrome only.';
  const action = snapshot.actionPermission === 'approved'
    ? 'Action permission approved, but sensitive pages still require exact-action confirmation.'
    : 'Action permission not approved; COE cannot click, type, submit, or navigate for the user.';
  const sensitive = snapshot.sensitivePage
    ? `Sensitive-page guard is active: ${snapshot.sensitiveReason ?? 'reason unavailable'}.`
    : 'Sensitive-page guard is not active for the current URL/title.';
  return [
    `Pop-out context: ${COE_WEBVIEW_POP_OUT_CONTRACT.context}; main renderer owns COE permissions.`,
    `URL: ${clean(snapshot.url) || 'home / no page loaded'}.`,
    `Title: ${clean(snapshot.title) || 'AI WebView Home'}.`,
    `Navigation: ${snapshot.isLoading ? 'loading' : 'idle'}; HTTPS: ${snapshot.isHttps ? 'yes' : 'no'}; pop-out created: ${snapshot.browserWindowCreated ? 'yes' : 'no'}.`,
    `Ceiling/control: ${snapshot.permissionCeiling} / ${snapshot.controlState}.`,
    inspect,
    action,
    sensitive,
    `User-approved selected text: ${selection ? selection : 'none'}.`,
    `Last summary: ${snapshot.lastSummary ? clip(snapshot.lastSummary, 400) : 'none'}.`,
    `Last notice: ${snapshot.lastNotice ? clip(snapshot.lastNotice, 260) : 'none'}.`,
  ].join(' ');
}

export function buildCoeWebViewNoPermissionMessage(kind: 'inspect' | 'act'): string {
  return kind === 'inspect'
    ? 'COE cannot inspect this page yet. Press "Let COE inspect this page?" first. Until then COE only sees URL, title, loading state, and browser chrome.'
    : 'COE cannot act on this page yet. Press "Let COE act on this page?" first. COE still must not submit forms, spend money, expose private fields, or act on sensitive pages without exact approval.';
}

export function buildCoeWebViewSummaryPrompt(userIntent: string, snapshot: CoeWebViewSnapshot, visiblePageText: string): string {
  const policy = canCoeInspectWebView(snapshot);
  if (!policy.allowed) return `${buildCoeWebViewNoPermissionMessage('inspect')}\n\nCurrent safe context: ${buildCoeWebViewSafeSummary(snapshot)}`;
  return [
    clean(userIntent) || 'Summarize the visible web page.',
    '',
    'Summarize only the approved visible page text below. Do not claim access to hidden DOM, password fields, payment fields, private form fields, cookies, account data, or page internals.',
    `Current safe context: ${buildCoeWebViewSafeSummary(snapshot)}`,
    '',
    `Approved visible page text:\n${clip(visiblePageText, 6000) || '[empty visible page text]'}`,
  ].join('\n');
}

export function buildCoeWebViewDraftFormPrompt(userIntent: string, snapshot: CoeWebViewSnapshot): string {
  return [
    clean(userIntent) || 'Draft text for the current web form.',
    '',
    'Draft form text only inside More AI. Do not type, click, submit, paste, or change the external web page. The user must review and manually copy/paste unless explicit action permission is approved later.',
    `Current safe context: ${buildCoeWebViewSafeSummary(snapshot)}`,
  ].join('\n');
}
