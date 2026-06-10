export const COE_AGENT_INTERRUPT_EVENT = 'coe:agent-interrupt';
export const COE_AGENT_INTERRUPT_CHECKPOINT_EVENT = 'coe:agent-interrupt-checkpoint';

export type CoeAgentInterruptTarget =
  | 'ide-agent'
  | 'chat'
  | 'coe-turn'
  | 'tool-chain'
  | 'all';

export interface CoeAgentInterruptDetail {
  source: string;
  target: CoeAgentInterruptTarget;
  reason: string;
  requestedAt: string;
  sessionId?: string;
  currentPhase?: string | null;
  lastAction?: string | null;
  correctionPrompt: string;
  nextCheckpointOnly: boolean;
}

export interface CoeAgentInterruptCheckpoint {
  sessionId: string;
  target: CoeAgentInterruptTarget;
  requestedAt: string;
  checkpointedAt?: string;
  source: string;
  reason: string;
  status: 'cancellation_requested' | 'checkpointed' | 'unsupported_next_checkpoint' | 'failed';
  correctionPrompt: string;
  partialMessageCount: number;
  partialToolCallCount: number;
  currentPhase?: string | null;
  lastAction?: string | null;
}

export function createCoeAgentInterruptDetail(input: {
  source: string;
  target: CoeAgentInterruptTarget;
  reason: string;
  sessionId?: string;
  currentPhase?: string | null;
  lastAction?: string | null;
  correctionPrompt?: string;
  nextCheckpointOnly?: boolean;
}): CoeAgentInterruptDetail {
  return {
    source: input.source,
    target: input.target,
    reason: input.reason,
    sessionId: input.sessionId,
    currentPhase: input.currentPhase ?? null,
    lastAction: input.lastAction ?? null,
    correctionPrompt: input.correctionPrompt ?? 'Stopped. What would you like to change?',
    nextCheckpointOnly: input.nextCheckpointOnly !== false,
    requestedAt: new Date().toISOString(),
  };
}

export function requestCoeAgentInterrupt(input: Parameters<typeof createCoeAgentInterruptDetail>[0]): CoeAgentInterruptDetail {
  const detail = createCoeAgentInterruptDetail(input);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(COE_AGENT_INTERRUPT_EVENT, { detail }));
  }
  return detail;
}

export function shouldInterruptTarget(
  detail: Pick<CoeAgentInterruptDetail, 'target'> | null | undefined,
  target: CoeAgentInterruptTarget,
): boolean {
  if (!detail) return false;
  if (detail.target === 'all') return true;
  if (target === 'coe-turn') return detail.target === 'coe-turn' || detail.target === 'chat';
  if (target === 'tool-chain') return detail.target === 'tool-chain' || detail.target === 'ide-agent';
  return detail.target === target;
}

export function isAgentInterruptStopError(message: string | null | undefined): boolean {
  return /\b(agent stopped by user|cancelled|canceled|interrupted|stop signal)\b/i.test(message ?? '');
}

export function buildAgentInterruptCheckpointMessage(checkpoint?: CoeAgentInterruptCheckpoint | null): string {
  const safePoint = checkpoint?.currentPhase || checkpoint?.lastAction
    ? ` I stopped near ${checkpoint.currentPhase || checkpoint.lastAction}.`
    : '';
  const supportNote = checkpoint?.status === 'unsupported_next_checkpoint'
    ? ' This action cannot stop instantly, so cancellation will occur at the next safe checkpoint.'
    : ' Partial work was checkpointed so the next run can continue from here.';
  return `Stopped. What would you like to change?${safePoint}${supportNote}`;
}

export function buildAgentInterruptCorrectionPrompt(
  correction: string,
  checkpoint: CoeAgentInterruptCheckpoint | null | undefined,
): string {
  const cleanCorrection = correction.trim();
  if (!checkpoint) return cleanCorrection;
  return [
    'INTERRUPT CORRECTION',
    'The previous coding agent run was stopped by the user and its partial work was checkpointed.',
    `Stopped session: ${checkpoint.sessionId}.`,
    checkpoint.currentPhase ? `Previous phase: ${checkpoint.currentPhase}.` : null,
    checkpoint.lastAction ? `Previous action: ${checkpoint.lastAction}.` : null,
    'User correction:',
    cleanCorrection,
    'Continue from the checkpoint. Preserve completed work, discard the interrupted direction when it conflicts with this correction, and state the new plan before further tools.',
  ].filter(Boolean).join('\n');
}
