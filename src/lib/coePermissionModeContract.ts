export type CoePermissionMode = 'ask' | 'guide' | 'draft' | 'do' | 'play';

export type CoePermissionActionCategory =
  | 'answer'
  | 'ui_guide'
  | 'draft'
  | 'file_write'
  | 'shell_command'
  | 'web_action'
  | 'generation_start'
  | 'external_app'
  | 'os_action'
  | 'app_state'
  | 'game_action'
  | 'unknown';

export interface CoePermissionModeSemantics {
  mode: CoePermissionMode;
  label: string;
  shortDescription: string;
  allowedActionModes: CoePermissionMode[];
  requiresConfirmationForDo: boolean;
}

export interface CoePermissionSurfaceCap {
  surfaceId: string;
  capMode: CoePermissionMode;
  reason: string;
}

export interface CoePermissionActionLike {
  id: string;
  label: string;
  mode: CoePermissionMode;
  safety?: string;
  requiresConfirmation?: boolean;
  requiredPermissions?: string[];
}

export interface CoePermissionSurfaceLike {
  surfaceId: string;
  surfaceLabel?: string;
  isRegistered?: boolean;
  metadata?: Record<string, unknown>;
}

export interface CoePermissionRequestLike {
  mode?: CoePermissionMode;
  confirmed?: boolean;
  intent?: string;
  requestedAt?: string;
}

export interface CoePermissionPolicyResult {
  allowed: boolean;
  status: 'allowed' | 'needs_approval' | 'blocked';
  requestedMode: CoePermissionMode;
  actionMode: CoePermissionMode;
  cap: CoePermissionSurfaceCap;
  actionCategory: CoePermissionActionCategory;
  message: string;
  needsApprovalReason?: string;
  nextSteps: string[];
}

export interface CoePermissionAuditEntry {
  id: string;
  timestamp: string;
  surfaceId: string;
  surfaceLabel?: string;
  actionId: string;
  actionLabel: string;
  actionMode: CoePermissionMode;
  requestedMode: CoePermissionMode;
  actionCategory: CoePermissionActionCategory;
  status: 'success' | 'needs_approval' | 'blocked' | 'failed';
  confirmed: boolean;
  reason: string;
  intent?: string;
}

export interface CoePanicStopDetail {
  reason: string;
  source: string;
  requestedAt: string;
}

export const COE_PERMISSION_AUDIT_EVENT = 'coe:permission-audit';
export const COE_PANIC_STOP_EVENT = 'coe:panic-stop';

export const COE_PERMISSION_MODE_SEMANTICS: Record<CoePermissionMode, CoePermissionModeSemantics> = {
  ask: {
    mode: 'ask',
    label: 'Ask',
    shortDescription: 'Answer only. COE does not point, draft, play, or act.',
    allowedActionModes: ['ask'],
    requiresConfirmationForDo: false,
  },
  guide: {
    mode: 'guide',
    label: 'Guide',
    shortDescription: 'Answer and highlight UI. COE does not draft, play, or act.',
    allowedActionModes: ['ask', 'guide'],
    requiresConfirmationForDo: false,
  },
  draft: {
    mode: 'draft',
    label: 'Draft',
    shortDescription: 'Prepare text, code, prompts, or actions without applying them.',
    allowedActionModes: ['ask', 'guide', 'draft'],
    requiresConfirmationForDo: false,
  },
  do: {
    mode: 'do',
    label: 'Do',
    shortDescription: 'Act only after the required confirmation prompt is accepted.',
    allowedActionModes: ['ask', 'guide', 'draft', 'do'],
    requiresConfirmationForDo: true,
  },
  play: {
    mode: 'play',
    label: 'Play',
    shortDescription: 'Game interaction only. COE may discuss or play inside a game surface.',
    allowedActionModes: ['ask', 'guide', 'play'],
    requiresConfirmationForDo: false,
  },
};

const DO_ACTION_WORDS: Array<[CoePermissionActionCategory, RegExp]> = [
  ['file_write', /\b(write|save|export|create file|edit file|modify file|delete file|rename file|move file)\b/i],
  ['shell_command', /\b(shell|terminal|command|script|npm|cargo|python|powershell|run test|run build)\b/i],
  ['web_action', /\b(click|type|submit|navigate|open url|web action|browser action|form)\b/i],
  ['generation_start', /\b(generate|render|create image|create video|music generation|tts|voice clone|download model)\b/i],
  ['external_app', /\b(open app|launch app|external app|program|photoshop|chrome|edge|word|excel|blender)\b/i],
  ['os_action', /\b(os action|system setting|install|service|windows|privilege)\b/i],
];

const permissionAuditEntries: CoePermissionAuditEntry[] = [];

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function readNestedRecord(value: unknown, key: string): Record<string, unknown> | null {
  if (!isRecord(value)) return null;
  const nested = value[key];
  return isRecord(nested) ? nested : null;
}

function isApproved(value: unknown): boolean {
  return value === 'approved' || value === true;
}

export function normalizeCoePermissionMode(mode: string | null | undefined): CoePermissionMode {
  return mode && mode in COE_PERMISSION_MODE_SEMANTICS ? mode as CoePermissionMode : 'ask';
}

export function coePermissionModeLabel(mode: CoePermissionMode): string {
  return COE_PERMISSION_MODE_SEMANTICS[mode].label;
}

export function coePermissionModeDescription(mode: CoePermissionMode): string {
  return COE_PERMISSION_MODE_SEMANTICS[mode].shortDescription;
}

export function modeAllowsCoeAction(selectedMode: CoePermissionMode, actionMode: CoePermissionMode): boolean {
  return COE_PERMISSION_MODE_SEMANTICS[selectedMode].allowedActionModes.includes(actionMode);
}

export function getCoeSurfacePermissionCap(surface: CoePermissionSurfaceLike): CoePermissionSurfaceCap {
  const surfaceId = surface.surfaceId.trim().toLowerCase();
  if (!surface.isRegistered) {
    return {
      surfaceId,
      capMode: 'guide',
      reason: 'Unregistered surfaces are capped at Ask/Guide until they publish a COE adapter.',
    };
  }

  if (surfaceId === 'webview') {
    const webView = readNestedRecord(surface.metadata, 'webView');
    const inspectApproved = isApproved(webView?.inspectPermission);
    const actionApproved = isApproved(webView?.actionPermission);
    if (actionApproved) {
      return {
        surfaceId,
        capMode: 'do',
        reason: 'AI WebView action permission is approved; Do actions still need exact confirmation.',
      };
    }
    if (inspectApproved) {
      return {
        surfaceId,
        capMode: 'draft',
        reason: 'AI WebView inspect permission is approved; COE may guide and draft but cannot click, type, submit, or navigate.',
      };
    }
    return {
      surfaceId,
      capMode: 'guide',
      reason: 'AI WebView defaults to Ask/Guide until the user approves page inspection.',
    };
  }

  if (surfaceId === 'colosseum') {
    return {
      surfaceId,
      capMode: 'play',
      reason: 'AI Colosseum is capped to Ask/Guide/Play interactions; spending, installs, settings, and OS actions remain blocked.',
    };
  }

  return {
    surfaceId,
    capMode: 'do',
    reason: 'Registered surface adapter may expose Ask, Guide, Draft, or Do actions under confirmation guardrails.',
  };
}

export function classifyCoePermissionAction(action: CoePermissionActionLike, intent = ''): CoePermissionActionCategory {
  if (action.mode === 'ask') return 'answer';
  if (action.mode === 'guide') return 'ui_guide';
  if (action.mode === 'play') return 'game_action';
  const haystack = `${action.id} ${action.label} ${(action.requiredPermissions ?? []).join(' ')} ${intent}`;
  for (const [category, pattern] of DO_ACTION_WORDS) {
    if (pattern.test(haystack)) return category;
  }
  if (action.mode === 'draft') return 'draft';
  if (action.mode === 'do') return 'app_state';
  return 'unknown';
}

export function actionRequiresCoeConfirmation(action: CoePermissionActionLike): boolean {
  return Boolean(action.requiresConfirmation || action.mode === 'do' || action.safety === 'do_confirm');
}

export function buildCoePermissionBlockedMessage(
  selectedMode: CoePermissionMode,
  actionMode: CoePermissionMode,
  actionLabel: string,
): string {
  const selected = coePermissionModeLabel(selectedMode);
  const required = coePermissionModeLabel(actionMode);
  return `COE is in ${selected} mode, so "${actionLabel}" is blocked. Switch to ${required} mode or choose a safer Ask/Guide request.`;
}

export function resolveCoePermissionPolicy(
  surface: CoePermissionSurfaceLike,
  action: CoePermissionActionLike,
  request: CoePermissionRequestLike = {},
): CoePermissionPolicyResult {
  const requestedMode = normalizeCoePermissionMode(request.mode);
  const cap = getCoeSurfacePermissionCap(surface);
  const actionCategory = classifyCoePermissionAction(action, request.intent);

  if (!modeAllowsCoeAction(requestedMode, action.mode)) {
    return {
      allowed: false,
      status: 'blocked',
      requestedMode,
      actionMode: action.mode,
      cap,
      actionCategory,
      message: buildCoePermissionBlockedMessage(requestedMode, action.mode, action.label),
      nextSteps: [`Select ${coePermissionModeLabel(action.mode)} mode before asking COE to run this action.`],
    };
  }

  if (!modeAllowsCoeAction(cap.capMode, action.mode)) {
    return {
      allowed: false,
      status: 'blocked',
      requestedMode,
      actionMode: action.mode,
      cap,
      actionCategory,
      message: `COE cannot run "${action.label}" on ${surface.surfaceLabel ?? surface.surfaceId}. ${cap.reason}`,
      nextSteps: ['Use the surface approval controls or choose a lower-risk Ask/Guide request.'],
    };
  }

  if (actionRequiresCoeConfirmation(action) && request.confirmed !== true) {
    return {
      allowed: false,
      status: 'needs_approval',
      requestedMode,
      actionMode: action.mode,
      cap,
      actionCategory,
      message: `COE needs confirmation before running "${action.label}".`,
      needsApprovalReason: confirmationReasonForCategory(actionCategory),
      nextSteps: ['Review the exact action and confirm before COE applies it.'],
    };
  }

  return {
    allowed: true,
    status: 'allowed',
    requestedMode,
    actionMode: action.mode,
    cap,
    actionCategory,
    message: `COE permission check passed for "${action.label}".`,
    nextSteps: [],
  };
}

export function confirmationReasonForCategory(category: CoePermissionActionCategory): string {
  switch (category) {
    case 'file_write':
      return 'File writes can change or create project/user files.';
    case 'shell_command':
      return 'Shell commands can change the workspace, start processes, or access local resources.';
    case 'web_action':
      return 'Web actions can click, type, submit, navigate, or affect external pages.';
    case 'generation_start':
      return 'Generation starts may spend credits, use local compute, or create files.';
    case 'external_app':
      return 'External app launches leave the More AI surface and can affect the desktop.';
    case 'os_action':
      return 'OS actions can change system state or require elevated permissions.';
    case 'app_state':
      return 'Do-mode actions can change More AI state and must be confirmed.';
    case 'game_action':
      return 'Game moves can change match state and may need move-level confirmation.';
    default:
      return 'This action requires explicit confirmation before COE applies it.';
  }
}

export function buildCoeActionConfirmationPrompt(input: {
  actionLabel: string;
  actionCategory?: CoePermissionActionCategory;
  reasons?: string[];
  intent?: string;
}): string {
  const reasons = input.reasons?.length
    ? input.reasons
    : [confirmationReasonForCategory(input.actionCategory ?? 'unknown')];
  const intent = input.intent?.trim() ? `\n\nUser request: ${input.intent.trim()}` : '';
  return `Confirm COE action: ${input.actionLabel}\n\nWhy confirmation is required:\n- ${reasons.join('\n- ')}${intent}\n\nCOE will not mark this complete unless the real tool or surface reports success.`;
}

export function buildCoePermissionAuditEntry(input: {
  surface: CoePermissionSurfaceLike;
  action: CoePermissionActionLike;
  request: CoePermissionRequestLike;
  status: CoePermissionAuditEntry['status'];
  reason: string;
  actionCategory?: CoePermissionActionCategory;
  timestamp?: string;
}): CoePermissionAuditEntry {
  const timestamp = input.timestamp ?? input.request.requestedAt ?? new Date().toISOString();
  const requestedMode = normalizeCoePermissionMode(input.request.mode);
  const actionCategory = input.actionCategory ?? classifyCoePermissionAction(input.action, input.request.intent);
  return {
    id: `${timestamp}:${input.surface.surfaceId}:${input.action.id}:${input.status}`,
    timestamp,
    surfaceId: input.surface.surfaceId,
    surfaceLabel: input.surface.surfaceLabel,
    actionId: input.action.id,
    actionLabel: input.action.label,
    actionMode: input.action.mode,
    requestedMode,
    actionCategory,
    status: input.status,
    confirmed: input.request.confirmed === true,
    reason: input.reason,
    intent: input.request.intent,
  };
}

export function recordCoePermissionAuditEntry(entry: CoePermissionAuditEntry): CoePermissionAuditEntry {
  permissionAuditEntries.push(entry);
  if (permissionAuditEntries.length > 100) permissionAuditEntries.splice(0, permissionAuditEntries.length - 100);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(COE_PERMISSION_AUDIT_EVENT, { detail: entry }));
  }
  return entry;
}

export function getCoePermissionAuditEntries(): CoePermissionAuditEntry[] {
  return [...permissionAuditEntries];
}

export function clearCoePermissionAuditEntries(): void {
  permissionAuditEntries.splice(0, permissionAuditEntries.length);
}

export function requestCoePanicStop(
  source = 'coe-command-bar',
  reason = 'User pressed Stop COE Action.',
): CoePanicStopDetail {
  const detail: CoePanicStopDetail = {
    source,
    reason,
    requestedAt: new Date().toISOString(),
  };
  if (typeof window !== 'undefined') {
    try { localStorage.setItem('coe_panic_stop_at', detail.requestedAt); } catch {}
    window.dispatchEvent(new CustomEvent(COE_PANIC_STOP_EVENT, { detail }));
  }
  return detail;
}
