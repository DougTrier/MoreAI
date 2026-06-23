// Copyright (c) 2026 Doug Trier / Trier OS. All Rights Reserved.

import type { CoeSurfaceAction, CoeSurfacePermissionMode } from './coeSurfaceContract';

export type CoeIdeActionKind =
  | 'ask_current_file'
  | 'draft_code_change'
  | 'propose_patch'
  | 'run_audit'
  | 'fix_error';

export const COE_IDE_VOICE_COMMAND_EVENT = 'coe:ide-voice-command';

export type CoeIdeVoiceCommandKind =
  | 'explain_function'
  | 'agent_changes'
  | 'find_usages'
  | 'run_tests';

export interface CoeIdeVoiceCommandDetail {
  kind: CoeIdeVoiceCommandKind;
  originalText: string;
  symbol?: string;
}

export interface CoeIdeDiagnostic {
  message: string;
  severity: 'error' | 'warning' | 'info' | 'hint';
  line: number;
  column: number;
  source?: string;
  code?: string;
}

export interface CoeIdeSnapshot {
  workspacePath: string | null;
  activeFilePath: string | null;
  activeFileName: string | null;
  cursorLine: number;
  cursorCol: number;
  selectedText: string | null;
  diagnostics: CoeIdeDiagnostic[];
  agentRunning: boolean;
  agentCurrentPhase: string | null;
  agentLastAction: string | null;
  agentTurnCount: number;
  agentToolCallCount: number;
  lastAgentSummary: string | null;
  lastAuditQuality: number | null;
  pendingWriteConfirmation: boolean;
  pendingCommandApproval: boolean;
  isDirty: boolean;
  fileError: string | null;
}

export const COE_IDE_ACTIONS: CoeSurfaceAction[] = [
  {
    id: 'ide.ask_current_file',
    label: 'Ask about current file',
    description: 'Answer questions using the active file, cursor, selection, diagnostics, and IDE state.',
    mode: 'ask',
    safety: 'ask',
    humanAliases: ['what file am i in', 'what does this code do', 'explain this error'],
  },
  {
    id: 'ide.draft_code_change',
    label: 'Draft code change',
    description: 'Draft a code change in text only without applying it to disk.',
    mode: 'draft',
    safety: 'draft',
    humanAliases: ['draft a fix', 'show me the change', 'write code but do not apply it'],
  },
  {
    id: 'ide.propose_patch',
    label: 'Propose patch',
    description: 'Create patch/file proposals that stay pending until the user applies them through the IDE.',
    mode: 'draft',
    safety: 'draft',
    humanAliases: ['make a patch', 'prepare file changes', 'queue a fix'],
  },
  {
    id: 'ide.run_audit',
    label: 'Audit project',
    description: 'Prepare a resumable IDE agent audit with progress and final report expectations.',
    mode: 'draft',
    safety: 'draft',
    requiresConfirmation: true,
    humanAliases: ['audit this project', 'scan this codebase', 'find runtime failures'],
  },
  {
    id: 'ide.fix_error',
    label: 'Fix current error',
    description: 'Use the active file, selected text, and diagnostics to prepare an error-fix flow.',
    mode: 'draft',
    safety: 'draft',
    humanAliases: ['fix this error', 'why is this failing', 'repair this diagnostic'],
  },
  {
    id: 'ide.write_files',
    label: 'Write files',
    description: 'Apply file writes only after the user explicitly enables write mode and confirms writes.',
    mode: 'do',
    safety: 'do_confirm',
    requiresConfirmation: true,
    humanAliases: ['apply the patch', 'write the files', 'make the changes'],
  },
  {
    id: 'ide.run_command',
    label: 'Run command',
    description: 'Run shell commands only through the IDE agent command approval prompt.',
    mode: 'do',
    safety: 'do_confirm',
    requiresConfirmation: true,
    humanAliases: ['run tests', 'run build', 'execute command'],
  },
];

function cleanText(value: string | null | undefined): string | null {
  const text = (value ?? '').trim();
  return text ? text : null;
}

function clip(value: string, max = 1200): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function formatOptional(value: string | number | null | undefined): string {
  return value === null || value === undefined || value === '' ? 'none' : String(value);
}

export function classifyCoeIdeVoiceCommand(text: string): CoeIdeVoiceCommandDetail | null {
  const normalized = text
    .toLowerCase()
    .replace(/[^a-z0-9\s_-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return null;
  const body = normalized
    .replace(/^(?:ok|okay|hey|hi|hello|please)\s+/, '')
    .replace(/^(?:dugbee|dug bee|dugg bee|dougbee|doug bee|duckbee|duck bee|dubbee|dub bee|duffbee|duff bee|duffy bee|coe|the bee)\s+/, '')
    .trim();
  if (!body) return null;

  if (/\b(explain|describe|walk me through)\b/.test(body) && /\b(function|method|symbol|current file|this code|selection)\b/.test(body)) {
    return { kind: 'explain_function', originalText: text };
  }
  if (/\bwhat\b.*\bagent\b.*\b(change|changed|do|did|write|edited)\b/.test(body) || /\b(summarize|summary)\b.*\b(latest|last)\b.*\b(agent|run|diff|changes)\b/.test(body)) {
    return { kind: 'agent_changes', originalText: text };
  }
  const usageMatch = body.match(/\bfind\s+(?:all\s+)?(?:uses|usages|references)\s+(?:of|for)\s+(.+)$/);
  if (usageMatch?.[1]) {
    return { kind: 'find_usages', originalText: text, symbol: usageMatch[1].trim() };
  }
  if (/\b(run|start|execute)\s+(?:the\s+)?(?:tests?|test suite|checks?)\b/.test(body) || /\btest\s+(?:this\s+)?(?:project|workspace|repo|app)\b/.test(body)) {
    return { kind: 'run_tests', originalText: text };
  }
  return null;
}

function formatDiagnostics(diagnostics: CoeIdeDiagnostic[], limit = 8): string {
  if (diagnostics.length === 0) return 'none';
  return diagnostics
    .slice(0, limit)
    .map((diag) => `${diag.severity.toUpperCase()} L${diag.line}:C${diag.column} ${diag.message}`)
    .join('\n');
}

export function buildCoeIdeSafeSummary(snapshot: CoeIdeSnapshot): string {
  const selectedText = cleanText(snapshot.selectedText);
  const lastSummary = cleanText(snapshot.lastAgentSummary);
  const diagCounts = snapshot.diagnostics.reduce<Record<string, number>>((counts, diag) => {
    counts[diag.severity] = (counts[diag.severity] ?? 0) + 1;
    return counts;
  }, {});
  const diagSummary = snapshot.diagnostics.length === 0
    ? 'no current Monaco diagnostics'
    : `${diagCounts.error ?? 0} errors, ${diagCounts.warning ?? 0} warnings, ${diagCounts.info ?? 0} info, ${diagCounts.hint ?? 0} hints`;

  return [
    `Workspace: ${formatOptional(snapshot.workspacePath)}.`,
    `Active file: ${formatOptional(snapshot.activeFilePath ?? snapshot.activeFileName)}.`,
    `Cursor: line ${snapshot.cursorLine}, column ${snapshot.cursorCol}.`,
    `Selection: ${selectedText ? `${selectedText.length} characters selected` : 'none'}.`,
    `Diagnostics: ${diagSummary}.`,
    `File state: ${snapshot.isDirty ? 'unsaved changes' : 'saved or unchanged'}${snapshot.fileError ? `; load error: ${snapshot.fileError}` : ''}.`,
    `Agent state: ${snapshot.agentRunning ? 'running' : 'idle'}${snapshot.agentCurrentPhase ? `, phase ${snapshot.agentCurrentPhase}` : ''}${snapshot.agentLastAction ? `, action ${snapshot.agentLastAction}` : ''}; turns ${snapshot.agentTurnCount}; tool calls ${snapshot.agentToolCallCount}.`,
    `Approvals: write confirmation ${snapshot.pendingWriteConfirmation ? 'pending' : 'not pending'}; command approval ${snapshot.pendingCommandApproval ? 'pending' : 'not pending'}.`,
    `Last audit quality: ${snapshot.lastAuditQuality ?? 'none'}.`,
    `Last agent summary: ${lastSummary ? clip(lastSummary, 500) : 'none'}.`,
  ].join(' ');
}

export function classifyCoeIdeRequest(text: string): CoeIdeActionKind | 'unknown' {
  const normalized = text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!normalized) return 'unknown';
  if (/\b(audit|scan|review|inspect|assess)\b/.test(normalized) && /\b(project|repo|repository|codebase|workspace|app)\b/.test(normalized)) {
    return 'run_audit';
  }
  if (/\b(fix|repair|debug|solve)\b/.test(normalized) && /\b(error|bug|failure|diagnostic|exception|crash|red)\b/.test(normalized)) {
    return 'fix_error';
  }
  if (/\b(patch|diff|apply path|file block|proposal|propose)\b/.test(normalized)) {
    return 'propose_patch';
  }
  if (/\b(draft|write|change|implement|refactor|add|update)\b/.test(normalized)) {
    return 'draft_code_change';
  }
  if (/\b(file|cursor|selection|diagnostic|explain|what|where|why|current)\b/.test(normalized)) {
    return 'ask_current_file';
  }
  return 'unknown';
}

export function coeIdeModeForAction(kind: CoeIdeActionKind): CoeSurfacePermissionMode {
  if (kind === 'ask_current_file') return 'ask';
  return 'draft';
}

export function requiresCoeIdeConfirmation(kind: CoeIdeActionKind, mode: CoeSurfacePermissionMode = coeIdeModeForAction(kind)): boolean {
  return mode === 'do' || kind === 'run_audit';
}

export function buildCoeIdeSystemInstruction(snapshot: CoeIdeSnapshot, kind: CoeIdeActionKind): string {
  const action = COE_IDE_ACTIONS.find((candidate) => candidate.id === `ide.${kind}`);
  return [
    'COE IDE CONTEXT',
    `Action: ${action?.label ?? kind}.`,
    `Safety mode: ${coeIdeModeForAction(kind)}.`,
    `Summary: ${buildCoeIdeSafeSummary(snapshot)}`,
    `Selected text: ${snapshot.selectedText ? clip(snapshot.selectedText, 1600) : 'none'}`,
    `Diagnostics:\n${formatDiagnostics(snapshot.diagnostics)}`,
    'Guardrails: In Ask and Draft modes, do not write files, run shell commands, install dependencies, change project state, or claim changes were applied. File writes and shell commands require the IDE approval path and explicit user confirmation.',
  ].join('\n');
}

export function buildCoeIdeAgentPrompt(kind: CoeIdeActionKind, userIntent: string, snapshot: CoeIdeSnapshot): string {
  const header = buildCoeIdeSystemInstruction(snapshot, kind);
  const activeFile = snapshot.activeFilePath ?? snapshot.activeFileName ?? '(no active file)';
  const selected = snapshot.selectedText ? `\n\nSELECTED TEXT:\n${clip(snapshot.selectedText, 2400)}` : '';
  const diagnostics = snapshot.diagnostics.length
    ? `\n\nCURRENT MONACO DIAGNOSTICS:\n${formatDiagnostics(snapshot.diagnostics, 20)}`
    : '\n\nCURRENT MONACO DIAGNOSTICS: none';

  if (kind === 'run_audit') {
    return `${header}

USER REQUEST:
${userIntent}

Run this as an IDE audit acceptance flow. Start with a short plan and wait for the user to approve before broad execution. Use the IDE agent workflow, preserve progress, and produce a deterministic final audit report with findings, affected files, reproduction notes, and residual risks. Keep file writes disabled unless the user explicitly enables Write files. Keep shell commands disabled unless the user explicitly enables Run commands or approves a command prompt.${diagnostics}`;
  }

  if (kind === 'fix_error') {
    return `${header}

USER REQUEST:
${userIntent}

Use the current file/error context to diagnose the issue. Active file: ${activeFile}. Cursor: line ${snapshot.cursorLine}, column ${snapshot.cursorCol}. Draft the smallest safe repair path first. If code changes are needed, propose them as reviewable patch/file blocks and do not apply them until the user confirms through the IDE approval path.${selected}${diagnostics}`;
  }

  if (kind === 'propose_patch') {
    return `${header}

USER REQUEST:
${userIntent}

Create a patch proposal only. Use the existing IDE review/apply path by presenting complete [FILE: relative/path] blocks where appropriate. Do not save files, run commands, or report that changes were applied.${selected}${diagnostics}`;
  }

  if (kind === 'draft_code_change') {
    return `${header}

USER REQUEST:
${userIntent}

Draft the code change in prose and, when useful, complete code blocks. Do not apply changes. If a file-level proposal is needed, clearly mark it as a pending proposal for the user to review.${selected}${diagnostics}`;
  }

  return `${header}

USER REQUEST:
${userIntent}

Answer using the active IDE context only. Do not modify files, run commands, or invent editor state.${selected}${diagnostics}`;
}
