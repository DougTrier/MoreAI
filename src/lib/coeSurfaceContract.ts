// Copyright (c) 2026 Doug Trier / Trier OS. All Rights Reserved.

import {
  buildCoePermissionAuditEntry,
  recordCoePermissionAuditEntry,
  resolveCoePermissionPolicy,
  type CoePermissionAuditEntry,
} from './coePermissionModeContract';
import { UI_MAP, type UIControl, type UISafety, type UITabInfo } from './uiMap';

export const COE_SURFACE_ACTION_STATUSES = [
  'success',
  'needs_approval',
  'blocked',
  'unavailable',
  'failed',
] as const;

export type CoeSurfaceActionStatus = typeof COE_SURFACE_ACTION_STATUSES[number];
export type CoeSurfacePermissionMode = 'ask' | 'guide' | 'draft' | 'do' | 'play';
export type CoeSurfaceRegistrationState = 'registered' | 'fallback';

export interface CoeSurfaceSelection {
  kind: string;
  id?: string;
  label?: string;
  text?: string;
  path?: string;
  metadata?: Record<string, unknown>;
}

export interface CoeSurfacePermissionRequirement {
  mode: CoeSurfacePermissionMode;
  label: string;
  requiresConfirmation: boolean;
  reason: string;
}

export interface CoeSurfaceAction {
  id: string;
  label: string;
  description: string;
  mode: CoeSurfacePermissionMode;
  safety: UISafety;
  requiresConfirmation?: boolean;
  requiredPermissions?: string[];
  humanAliases?: string[];
  inputSchema?: Record<string, unknown>;
}

export interface CoeSurfaceActionRequest {
  actionId: string;
  intent?: string;
  mode?: CoeSurfacePermissionMode;
  input?: Record<string, unknown>;
  confirmed?: boolean;
  userFacingLabel?: string;
  requestedAt?: string;
}

export interface CoeSurfaceActionResult {
  status: CoeSurfaceActionStatus;
  actionId: string;
  surfaceId: string;
  message: string;
  output?: unknown;
  needsApprovalReason?: string;
  error?: string;
  nextSteps?: string[];
  auditEntry?: CoePermissionAuditEntry;
}

export interface CoeSurfaceContext {
  activeTab: string;
  surfaceId: string;
  surfaceLabel: string;
  surfaceDescription: string;
  selectedItem: CoeSurfaceSelection | null;
  activeFile: string | null;
  cursorLine: number | null;
  userSelection: string | null;
  safeSummary: string;
  availableActions: CoeSurfaceAction[];
  permissionRequirements: Record<CoeSurfacePermissionMode, CoeSurfacePermissionRequirement>;
  lastError: string | null;
  isRegistered: boolean;
  registrationState: CoeSurfaceRegistrationState;
  generatedAt: string;
  metadata: Record<string, unknown>;
}

export type CoeSurfaceContextProvider =
  (baseContext: CoeSurfaceContext) => CoeSurfaceContext | Promise<CoeSurfaceContext>;

export type CoeSurfaceActionHandler =
  (request: CoeSurfaceActionRequest, context: CoeSurfaceContext) =>
    CoeSurfaceActionResult | Promise<CoeSurfaceActionResult>;

export interface CoeSurfaceAdapter {
  surfaceId: string;
  contextProvider?: CoeSurfaceContextProvider;
  actions?: CoeSurfaceAction[];
  actionHandlers?: Record<string, CoeSurfaceActionHandler>;
}

const ASK_GUIDE_ACTION_IDS = new Set(['coe.ask_surface', 'coe.guide_surface']);

function normalizeSurfaceId(surfaceId: string): string {
  const normalized = surfaceId.trim().toLowerCase();
  return normalized || 'unknown';
}

function permissionRequirements(): Record<CoeSurfacePermissionMode, CoeSurfacePermissionRequirement> {
  return {
    ask: {
      mode: 'ask',
      label: 'Ask',
      requiresConfirmation: false,
      reason: 'COE may answer questions using safe screen context.',
    },
    guide: {
      mode: 'guide',
      label: 'Guide',
      requiresConfirmation: false,
      reason: 'COE may explain what the user is looking at and point to available controls.',
    },
    draft: {
      mode: 'draft',
      label: 'Draft',
      requiresConfirmation: false,
      reason: 'COE may draft content only when the surface registers a draft-capable adapter.',
    },
    do: {
      mode: 'do',
      label: 'Do',
      requiresConfirmation: true,
      reason: 'COE must get confirmation before changing app state, files, settings, or external systems.',
    },
    play: {
      mode: 'play',
      label: 'Play',
      requiresConfirmation: false,
      reason: 'COE may participate in live interaction only when the surface registers a play-capable adapter.',
    },
  };
}

function actionModeFromSafety(safety?: UISafety): CoeSurfacePermissionMode {
  if (safety === 'draft') return 'draft';
  if (safety === 'do_confirm') return 'do';
  if (safety === 'blocked') return 'guide';
  if (safety === 'guide') return 'guide';
  return 'ask';
}

function actionFromControl(surfaceId: string, control: UIControl, index: number): CoeSurfaceAction {
  const safety = control.safety ?? 'ask';
  return {
    id: control.actionRef ?? `${surfaceId}.control.${index + 1}`,
    label: control.element,
    description: control.helpText ?? control.action,
    mode: actionModeFromSafety(safety),
    safety,
    requiresConfirmation: safety === 'do_confirm',
    humanAliases: control.aliases,
  };
}

function defaultAskGuideActions(surfaceLabel: string): CoeSurfaceAction[] {
  return [
    {
      id: 'coe.ask_surface',
      label: `Ask about ${surfaceLabel}`,
      description: 'Answer questions about the current screen without taking action.',
      mode: 'ask',
      safety: 'ask',
      humanAliases: ['what am I looking at', 'what can I do here'],
    },
    {
      id: 'coe.guide_surface',
      label: `Guide around ${surfaceLabel}`,
      description: 'Explain where controls are and how the user can operate them.',
      mode: 'guide',
      safety: 'guide',
      humanAliases: ['show me where', 'walk me through this screen'],
    },
  ];
}

function safeSummaryForSurface(surfaceId: string, info: UITabInfo | undefined): string {
  if (!info) {
    return `Unknown surface "${surfaceId}". COE can answer general questions and guide only from the current user-visible context.`;
  }

  const visibleState = (info.visibleState ?? []).slice(0, 5).join('; ');
  const controls = info.controls.slice(0, 6).map((control) => control.element).join(', ');
  const visibleStateText = visibleState ? ` Visible state signals: ${visibleState}.` : '';
  const controlsText = controls ? ` Common controls: ${controls}.` : '';
  return `${info.label} (${info.subtitle}): ${info.description}.${visibleStateText}${controlsText}`;
}

function fallbackActions(surfaceId: string, info: UITabInfo | undefined): CoeSurfaceAction[] {
  const surfaceLabel = info?.label ?? surfaceId;
  return defaultAskGuideActions(surfaceLabel);
}

function buildBaseSurfaceContext(
  surfaceIdInput: string,
  activeTabInput: string | undefined,
  isRegistered: boolean,
  adapterActions?: CoeSurfaceAction[],
): CoeSurfaceContext {
  const surfaceId = normalizeSurfaceId(surfaceIdInput);
  const activeTab = normalizeSurfaceId(activeTabInput ?? surfaceId);
  const info = UI_MAP[surfaceId];
  const surfaceLabel = info?.label ?? surfaceId;
  const mappedActions = isRegistered && !adapterActions?.length
    ? info?.controls.map((control, index) => actionFromControl(surfaceId, control, index)) ?? []
    : [];

  return {
    activeTab,
    surfaceId,
    surfaceLabel,
    surfaceDescription: info?.description ?? 'Unregistered surface with no static UI map entry.',
    selectedItem: null,
    activeFile: null,
    cursorLine: null,
    userSelection: null,
    safeSummary: safeSummaryForSurface(surfaceId, info),
    availableActions: adapterActions?.length ? adapterActions : (mappedActions.length ? mappedActions : fallbackActions(surfaceId, info)),
    permissionRequirements: permissionRequirements(),
    lastError: null,
    isRegistered,
    registrationState: isRegistered ? 'registered' : 'fallback',
    generatedAt: new Date().toISOString(),
    metadata: {
      source: info ? 'ui_map' : 'unknown_surface',
      routeId: info?.routeId ?? null,
      componentId: info?.componentId ?? null,
    },
  };
}

function isPromiseLike(value: unknown): value is Promise<unknown> {
  return Boolean(value && typeof (value as Promise<unknown>).then === 'function');
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function normalizeContext(
  context: CoeSurfaceContext,
  adapter: CoeSurfaceAdapter,
  surfaceId: string,
  activeTab: string | undefined,
): CoeSurfaceContext {
  const base = buildBaseSurfaceContext(surfaceId, activeTab, true, adapter.actions);
  return {
    ...base,
    ...context,
    activeTab: context.activeTab || base.activeTab,
    surfaceId: context.surfaceId || base.surfaceId,
    surfaceLabel: context.surfaceLabel || base.surfaceLabel,
    surfaceDescription: context.surfaceDescription || base.surfaceDescription,
    safeSummary: context.safeSummary || base.safeSummary,
    availableActions: context.availableActions.length ? context.availableActions : base.availableActions,
    permissionRequirements: {
      ...base.permissionRequirements,
      ...context.permissionRequirements,
    },
    isRegistered: true,
    registrationState: 'registered',
    generatedAt: context.generatedAt || base.generatedAt,
    metadata: {
      ...base.metadata,
      ...context.metadata,
    },
  };
}

function actionNeedsApproval(action: CoeSurfaceAction): boolean {
  return Boolean(action.requiresConfirmation || action.mode === 'do' || action.safety === 'do_confirm');
}

function actionNeedsDoAudit(action: CoeSurfaceAction, requestedMode: CoeSurfacePermissionMode): boolean {
  return action.mode === 'do' || requestedMode === 'do' || action.safety === 'do_confirm';
}

function auditStatusFromResult(status: CoeSurfaceActionStatus): CoePermissionAuditEntry['status'] {
  if (status === 'success') return 'success';
  if (status === 'needs_approval') return 'needs_approval';
  if (status === 'blocked') return 'blocked';
  return 'failed';
}

function guardrailResult(
  status: CoeSurfaceActionStatus,
  surfaceId: string,
  actionId: string,
  message: string,
  extra: Partial<CoeSurfaceActionResult> = {},
): CoeSurfaceActionResult {
  return {
    status,
    surfaceId,
    actionId,
    message,
    ...extra,
  };
}

export function buildFallbackSurfaceContext(surfaceId: string, activeTab?: string): CoeSurfaceContext {
  return buildBaseSurfaceContext(surfaceId, activeTab, false);
}

export class CoeSurfaceRegistry {
  private readonly adapters = new Map<string, CoeSurfaceAdapter>();

  registerSurface(adapter: CoeSurfaceAdapter): () => void {
    const surfaceId = normalizeSurfaceId(adapter.surfaceId);
    this.adapters.set(surfaceId, {
      ...adapter,
      surfaceId,
    });
    return () => this.unregisterSurface(surfaceId);
  }

  unregisterSurface(surfaceIdInput: string): void {
    this.adapters.delete(normalizeSurfaceId(surfaceIdInput));
  }

  hasSurface(surfaceIdInput: string): boolean {
    return this.adapters.has(normalizeSurfaceId(surfaceIdInput));
  }

  registeredSurfaceIds(): string[] {
    return [...this.adapters.keys()].sort();
  }

  getContextSync(surfaceIdInput: string, activeTabInput?: string): CoeSurfaceContext {
    const surfaceId = normalizeSurfaceId(surfaceIdInput);
    const adapter = this.adapters.get(surfaceId);
    if (!adapter) return buildBaseSurfaceContext(surfaceId, activeTabInput, false);

    const base = buildBaseSurfaceContext(surfaceId, activeTabInput, true, adapter.actions);
    if (!adapter.contextProvider) return base;

    try {
      const provided = adapter.contextProvider(base);
      if (isPromiseLike(provided)) {
        return {
          ...base,
          lastError: 'Registered COE surface context provider is async; sync prompt context used safe base context.',
        };
      }
      return normalizeContext(provided, adapter, surfaceId, activeTabInput);
    } catch (error) {
      return {
        ...base,
        lastError: errorMessage(error),
      };
    }
  }

  async getContext(surfaceIdInput: string, activeTabInput?: string): Promise<CoeSurfaceContext> {
    const surfaceId = normalizeSurfaceId(surfaceIdInput);
    const adapter = this.adapters.get(surfaceId);
    if (!adapter) return buildBaseSurfaceContext(surfaceId, activeTabInput, false);

    const base = buildBaseSurfaceContext(surfaceId, activeTabInput, true, adapter.actions);
    if (!adapter.contextProvider) return base;

    try {
      const provided = await adapter.contextProvider(base);
      return normalizeContext(provided, adapter, surfaceId, activeTabInput);
    } catch (error) {
      return {
        ...base,
        lastError: errorMessage(error),
      };
    }
  }

  async requestAction(surfaceIdInput: string, request: CoeSurfaceActionRequest): Promise<CoeSurfaceActionResult> {
    const surfaceId = normalizeSurfaceId(surfaceIdInput);
    const adapter = this.adapters.get(surfaceId);
    const context = await this.getContext(surfaceId);
    const requestedMode = request.mode ?? 'ask';
    const action = context.availableActions.find((candidate) => candidate.id === request.actionId);

    if (!adapter) {
      if (action) {
        const policy = resolveCoePermissionPolicy(context, action, request);
        if (!policy.allowed) {
          return guardrailResult(
            policy.status === 'needs_approval' ? 'needs_approval' : 'blocked',
            surfaceId,
            request.actionId,
            policy.message,
            {
              needsApprovalReason: policy.needsApprovalReason,
              nextSteps: policy.nextSteps,
            },
          );
        }
      }

      if (requestedMode === 'ask' || requestedMode === 'guide' || ASK_GUIDE_ACTION_IDS.has(request.actionId)) {
        return guardrailResult(
          'success',
          surfaceId,
          request.actionId,
          'COE handled this as an Ask/Guide request because the surface is not registered for actions.',
          { output: { safeSummary: context.safeSummary } },
        );
      }

      return guardrailResult(
        'blocked',
        surfaceId,
        request.actionId,
        'This surface has no registered COE adapter. Only Ask and Guide actions are allowed.',
        { nextSteps: ['Register a surface adapter before allowing COE to draft, do, or play on this screen.'] },
      );
    }

    if (!action) {
      return guardrailResult(
        'unavailable',
        surfaceId,
        request.actionId,
        'The registered surface does not advertise this COE action.',
      );
    }

    const policy = resolveCoePermissionPolicy(context, action, request);
    const shouldAudit = actionNeedsDoAudit(action, policy.requestedMode);
    const audit = (status: CoePermissionAuditEntry['status'], reason: string): CoePermissionAuditEntry | undefined => {
      if (!shouldAudit) return undefined;
      return recordCoePermissionAuditEntry(buildCoePermissionAuditEntry({
        surface: context,
        action,
        request,
        status,
        reason,
        actionCategory: policy.actionCategory,
      }));
    };

    if (!policy.allowed && policy.status === 'blocked') {
      const auditEntry = audit('blocked', policy.message);
      return guardrailResult(
        'blocked',
        surfaceId,
        request.actionId,
        policy.message,
        {
          auditEntry,
          nextSteps: policy.nextSteps,
        },
      );
    }

    if ((!policy.allowed && policy.status === 'needs_approval') || (actionNeedsApproval(action) && request.confirmed !== true)) {
      const needsApprovalReason = policy.needsApprovalReason ?? context.permissionRequirements.do.reason;
      const auditEntry = audit('needs_approval', needsApprovalReason);
      return guardrailResult(
        'needs_approval',
        surfaceId,
        request.actionId,
        policy.message,
        { auditEntry, needsApprovalReason },
      );
    }

    const handler = adapter.actionHandlers?.[request.actionId];
    if (!handler) {
      if (action.mode === 'ask' || action.mode === 'guide') {
        return guardrailResult(
          'success',
          surfaceId,
          request.actionId,
          'COE handled this with safe surface awareness; no action handler was needed.',
          { output: { safeSummary: context.safeSummary } },
        );
      }

      return guardrailResult(
        'unavailable',
        surfaceId,
        request.actionId,
        'The surface advertises this action but has not registered a handler for it.',
      );
    }

    try {
      const result = await handler(request, context);
      const auditEntry = audit(auditStatusFromResult(result.status), result.message);
      return {
        ...result,
        actionId: result.actionId || request.actionId,
        surfaceId: result.surfaceId || surfaceId,
        auditEntry: result.auditEntry ?? auditEntry,
      };
    } catch (error) {
      const auditEntry = audit('failed', errorMessage(error));
      return guardrailResult(
        'failed',
        surfaceId,
        request.actionId,
        'The COE surface action handler failed.',
        { auditEntry, error: errorMessage(error) },
      );
    }
  }
}

export const coeSurfaceRegistry = new CoeSurfaceRegistry();

export function registerCoeSurfaceAdapter(adapter: CoeSurfaceAdapter): () => void {
  return coeSurfaceRegistry.registerSurface(adapter);
}

export function getCoeSurfaceContext(surfaceId: string, activeTab?: string): Promise<CoeSurfaceContext> {
  return coeSurfaceRegistry.getContext(surfaceId, activeTab);
}

export function getCoeSurfaceContextSync(surfaceId: string, activeTab?: string): CoeSurfaceContext {
  return coeSurfaceRegistry.getContextSync(surfaceId, activeTab);
}

export function requestCoeSurfaceAction(
  surfaceId: string,
  request: CoeSurfaceActionRequest,
): Promise<CoeSurfaceActionResult> {
  return coeSurfaceRegistry.requestAction(surfaceId, request);
}

function formatOptional(value: string | number | null): string {
  return value === null || value === '' ? 'none' : String(value);
}

export function buildCoeSurfaceContextBlock(surfaceId: string, activeTab?: string): string {
  const context = getCoeSurfaceContextSync(surfaceId, activeTab);
  const actions = context.availableActions
    .map((action) => `- ${action.label} (id=${action.id}, mode=${action.mode}, safety=${action.safety})`)
    .join('\n');
  const permissions = Object.values(context.permissionRequirements)
    .map((requirement) => `- ${requirement.mode}: ${requirement.reason}`)
    .join('\n');
  const guardrail = context.isRegistered
    ? 'This surface has a registered COE adapter. Use only advertised actions and respect permission requirements.'
    : 'This surface has no registered COE adapter. COE may Ask/Guide only; Draft, Do, and Play actions are blocked until a surface adapter registers handlers.';

  return `

COE SURFACE CONTEXT
- Active tab: ${context.activeTab}
- Surface ID: ${context.surfaceId}
- Human-facing surface: ${context.surfaceLabel}
- Selected item: ${context.selectedItem?.label ?? 'none'}
- Active file: ${formatOptional(context.activeFile)}
- Cursor line: ${formatOptional(context.cursorLine)}
- User selection: ${formatOptional(context.userSelection)}
- Last error: ${formatOptional(context.lastError)}
- Safe summary: ${context.safeSummary}
Available COE actions:
${actions}
Permission requirements:
${permissions}
Guardrail: ${guardrail}
`;
}
