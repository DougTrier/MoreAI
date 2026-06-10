import { redactPreciseLocationText } from './coeLocationContext';

export interface CoeSessionTurn {
  id: number;
  session_id: string;
  role: 'user' | 'assistant' | 'bee' | string;
  content: string;
  tab_context?: string | null;
  timestamp: string;
}

export interface CoeSessionContinuitySummary {
  turnCount: number;
  surfaces: string[];
  lastUserRequest: string | null;
  lastAssistantReply: string | null;
  recallText: string;
  continuityBlock: string;
}

export const COE_PROJECT_MEMORY_APPROVAL_KEY = 'coe_project_memory_approved';

const SECRET_VALUE = '[redacted-secret]';
const API_KEY_VALUE = '[redacted-api-key]';
const PAYMENT_VALUE = '[redacted-payment-data]';
const PRIVATE_VALUE = '[redacted-private-field]';

const RECALL_PATTERNS = [
  'what did we talk about',
  'what have we talked about',
  'catch me up on our conversation',
  'what was that you said earlier',
  'what did you say earlier',
  'remind me what we discussed',
  'what were we talking about',
  'conversation history',
  'our conversation',
  'what did we cover',
  'recap our conversation',
  'what have we covered',
  'what did we say',
  'earlier conversation',
  'what was said',
  'conversation recap',
  'our chat',
  'what was our chat about',
  'previous conversation',
  'earlier chat',
  'what did we chat about',
] as const;

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function clip(value: string, max: number): string {
  const clean = value.trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, Math.max(0, max - 3)).trimEnd()}...`;
}

export function redactCoeSessionText(value: string, maxLength = 1800): string {
  let text = redactPreciseLocationText(value)
    .replace(/\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/g, API_KEY_VALUE)
    .replace(/\bsk-ant-[A-Za-z0-9_-]{20,}\b/g, API_KEY_VALUE)
    .replace(/\bsk-or-[A-Za-z0-9_-]{20,}\b/g, API_KEY_VALUE)
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, API_KEY_VALUE)
    .replace(/\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g, API_KEY_VALUE)
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, API_KEY_VALUE)
    .replace(/\b(?:Bearer|Token)\s+[A-Za-z0-9._~+/=-]{12,}\b/gi, `Bearer ${SECRET_VALUE}`)
    .replace(
      /\b(api[_\s-]?key|password|passcode|secret|token|authorization|auth[_\s-]?token|client[_\s-]?secret)\s*[:=]\s*["']?(?!\[redacted-)[^"'\s,;]{4,}/gi,
      (_match, label: string) => `${label}: ${SECRET_VALUE}`,
    )
    .replace(/\b(?:\d[ -]*?){13,19}\b/g, PAYMENT_VALUE)
    .replace(/\b\d{3}-\d{2}-\d{4}\b/g, PAYMENT_VALUE)
    .replace(/\b(cvv|cvc|card number|credit card|payment field)\s*[:=]\s*(?!\[redacted-)[^;\n]+/gi, (_match, label: string) => `${label}: ${PAYMENT_VALUE}`)
    .replace(/\b(private|hidden)\s+(?:field|input|form field)\s*[:=]\s*[^;\n]+/gi, (_match, label: string) => `${label} field: ${PRIVATE_VALUE}`)
    .replace(/\b[A-Za-z]:\\(?:Users|Documents and Settings)\\[^\s]+/g, '[redacted-local-path]');

  text = text.replace(/\s+/g, ' ').trim();
  return clip(text, maxLength);
}

export function sanitizeCoeTabContext(value: string | null | undefined): string {
  const redacted = redactCoeSessionText(value ?? '', 160).trim();
  return redacted || 'unknown surface';
}

export function sanitizeCoeSessionTurn(turn: CoeSessionTurn): CoeSessionTurn {
  return {
    ...turn,
    content: redactCoeSessionText(turn.content, 1200),
    tab_context: sanitizeCoeTabContext(turn.tab_context),
  };
}

export function sanitizeCoeSessionTurns(turns: CoeSessionTurn[]): CoeSessionTurn[] {
  return turns.map(sanitizeCoeSessionTurn);
}

export function isCoeRecallRequest(text: string): boolean {
  const normalized = normalizeText(text);
  if (!normalized) return false;
  return RECALL_PATTERNS.some((pattern) => normalized.includes(normalizeText(pattern)));
}

export function buildCoeSessionRecallResponse(turns: CoeSessionTurn[], limit = 6): string {
  const safeTurns = sanitizeCoeSessionTurns(turns)
    .filter((turn) => turn.content.trim().length > 0)
    .slice(-limit);
  if (safeTurns.length === 0) {
    return "We haven't talked about anything yet in this COE session. Ask me something, and I will keep the safe highlights here.";
  }

  const lines = safeTurns.map((turn) => {
    const speaker = turn.role === 'user' ? 'You' : 'COE';
    const surface = sanitizeCoeTabContext(turn.tab_context);
    return `${speaker} on ${surface}: ${clip(turn.content, 140)}`;
  });
  return `Here is what we have covered in this COE session: ${lines.join(' | ')}`;
}

export function buildCoeSessionContinuitySummary(turns: CoeSessionTurn[], limit = 8): CoeSessionContinuitySummary {
  const safeTurns = sanitizeCoeSessionTurns(turns).filter((turn) => turn.content.trim().length > 0);
  const recentTurns = safeTurns.slice(-limit);
  const surfaces = [...new Set(recentTurns.map((turn) => sanitizeCoeTabContext(turn.tab_context)))].filter(Boolean);
  const lastUserRequest = [...recentTurns].reverse().find((turn) => turn.role === 'user')?.content ?? null;
  const lastAssistantReply = [...recentTurns].reverse().find((turn) => turn.role !== 'user')?.content ?? null;
  const continuityLines = recentTurns.map((turn) => {
    const speaker = turn.role === 'user' ? 'User' : 'COE';
    return `- ${speaker} (${sanitizeCoeTabContext(turn.tab_context)}): ${clip(turn.content, 160)}`;
  });

  return {
    turnCount: safeTurns.length,
    surfaces,
    lastUserRequest,
    lastAssistantReply,
    recallText: buildCoeSessionRecallResponse(recentTurns, limit),
    continuityBlock: continuityLines.length
      ? `COE SESSION CONTINUITY\n${continuityLines.join('\n')}`
      : 'COE SESSION CONTINUITY\n- No safe prior turns in this session.',
  };
}
