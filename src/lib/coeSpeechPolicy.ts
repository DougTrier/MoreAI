export type CoeOutputChannel = 'work' | 'speech';

export type CoeSpeechBlockReason =
  | 'code_block'
  | 'raw_json'
  | 'raw_table'
  | 'file_diff'
  | 'stack_trace'
  | 'shell_output'
  | 'long_log'
  | 'raw_tool_payload';

export interface CoeSpeechPolicyOptions {
  maxWords?: number;
  fallbackSummary?: string;
  streaming?: boolean;
}

export interface CoeSpeechPolicyResult {
  originalText: string;
  speechText: string;
  blocked: boolean;
  blockedReasons: CoeSpeechBlockReason[];
  blockedRatio: number;
  workChannelRequired: boolean;
  channels: CoeOutputChannel[];
  spokenSummary: string;
}

export const COE_DUAL_CHANNEL_OUTPUT_GUIDANCE = `Dual-channel output policy:
- Work channel: put code, file diffs, JSON, raw tool payloads, shell output, stack traces, tables, logs, and detailed audit material in the visible work panel.
- Speech channel: speak only a natural human summary. Do not read code blocks, raw JSON, diffs, logs, shell output, stack traces, or tool payloads aloud.
- When coding, describe the intent, progress, result, and any needed human decision in plain language while the code itself goes to the work channel.`;

const DEFAULT_FALLBACK =
  'I have the technical details ready in the work panel. I will keep the spoken version short.';

function uniqueReasons(reasons: CoeSpeechBlockReason[]): CoeSpeechBlockReason[] {
  return [...new Set(reasons)];
}

function normalizeLineEndings(value: string): string {
  return value.replace(/\r\n?/g, '\n');
}

function collapseSpeechWhitespace(value: string): string {
  return value
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .trim();
}

function clipWords(value: string, maxWords: number): string {
  const words = value.trim().split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) return value.trim();
  return `${words.slice(0, maxWords).join(' ')}...`;
}

function lineRatio(text: string, predicate: (line: string) => boolean): number {
  const lines = normalizeLineEndings(text).split('\n').filter((line) => line.trim().length > 0);
  if (lines.length === 0) return 0;
  return lines.filter(predicate).length / lines.length;
}

function looksLikeRawJson(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (
    ((trimmed.startsWith('{') && trimmed.endsWith('}')) ||
      (trimmed.startsWith('[') && trimmed.endsWith(']'))) &&
    trimmed.length >= 8
  ) {
    try {
      JSON.parse(trimmed);
      return true;
    } catch {
      // Continue with structural checks below.
    }
  }
  return lineRatio(trimmed, (line) =>
    /^\s*(?:[{},]|\[|\])+\s*$/.test(line) ||
    /^\s*"[^"]+"\s*:/.test(line) ||
    /^\s*[\w.-]+\s*:\s*[{[]/.test(line),
  ) >= 0.55;
}

function looksLikeRawToolPayload(text: string): boolean {
  return /"debug_context"|"recent_errors"|"recent_logs"|"tool_call"|"tool_calls"|"arguments"|"output_text"|"function_call"|<tool_result|<\/tool_result>|Invoke-RestMethod|ConvertTo-Json/i.test(text);
}

function looksLikeDiff(text: string): boolean {
  if (/^diff --git\b|^@@\s|^\+\+\+\s|^---\s/m.test(text)) return true;
  return lineRatio(text, (line) => /^[+-](?!\s)(?![+-]\s)/.test(line)) >= 0.35;
}

function looksLikeStackTrace(text: string): boolean {
  return /Traceback \(most recent call last\)|^\s*at\s+.+:\d+:\d+\)?|React Hook.*changed size between renders|UnhandledPromiseRejection|panic:|thread '.+' panicked/im.test(text);
}

function looksLikeShellOutput(text: string): boolean {
  if (/^PS\s+[A-Z]:\\.*>|^[A-Z]:\\[^>]+>\s*|^\$\s+\S+|^>\s*(npm|pnpm|yarn|cargo|python|node|git)\s+/m.test(text)) return true;
  return lineRatio(text, (line) =>
    /^\s*(npm|pnpm|yarn|cargo|python|node|git)\s+/.test(line) ||
    /^\s*(Exit code|Wall time|Output):/i.test(line) ||
    /^\s*(error|warning):\s+/i.test(line),
  ) >= 0.35;
}

function looksLikeRawTable(text: string): boolean {
  const lines = normalizeLineEndings(text).split('\n');
  const tableLines = lines.filter((line) => /^\s*\|.+\|\s*$/.test(line));
  return tableLines.length >= 2 && tableLines.some((line) => /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line));
}

function looksLikeLongLog(text: string): boolean {
  const lines = normalizeLineEndings(text).split('\n').filter((line) => line.trim());
  if (lines.length < 4) return false;
  const logLines = lines.filter((line) =>
    /^\s*\[?\d{2}:\d{2}:\d{2}/.test(line) ||
    /^\s*\d{4}-\d{2}-\d{2}[T\s]/.test(line) ||
    /^\s*(INFO|WARN|WARNING|ERROR|DEBUG|TRACE)\b[:\s-]/i.test(line),
  );
  return logLines.length >= 4 && logLines.length / lines.length >= 0.4;
}

function looksLikeCodeSnippet(text: string): boolean {
  if (/```|^\s*(export|import|const|let|var|function|class|interface|type)\s+\w+/m.test(text)) return true;
  const codeRatio = lineRatio(text, (line) =>
    /^\s*(if|for|while|switch|try|catch|return|await|async)\b/.test(line) ||
    /[{};]\s*$/.test(line) ||
    /^\s*[})\]];?\s*$/.test(line),
  );
  return codeRatio >= 0.45;
}

export function classifyCoeSpeechContent(rawText: string): CoeSpeechBlockReason[] {
  const text = normalizeLineEndings(rawText ?? '');
  const reasons: CoeSpeechBlockReason[] = [];
  if (!text.trim()) return reasons;

  if (/```[\s\S]*?```/.test(text) || looksLikeCodeSnippet(text)) reasons.push('code_block');
  if (looksLikeRawJson(text)) reasons.push('raw_json');
  if (looksLikeRawToolPayload(text)) reasons.push('raw_tool_payload');
  if (looksLikeRawTable(text)) reasons.push('raw_table');
  if (looksLikeDiff(text)) reasons.push('file_diff');
  if (looksLikeStackTrace(text)) reasons.push('stack_trace');
  if (looksLikeShellOutput(text)) reasons.push('shell_output');
  if (looksLikeLongLog(text)) reasons.push('long_log');

  return uniqueReasons(reasons);
}

function stripBlockedSections(rawText: string): string {
  let text = normalizeLineEndings(rawText);

  text = text.replace(/```[\s\S]*?```/g, ' ');
  text = text.replace(/`[^`\n]+`/g, ' ');
  text = text.replace(/\{[\s\S]*?"debug_context"[\s\S]*?\}/gi, ' ');
  text = text.replace(/\{[\s\S]*?"tool_calls?"[\s\S]*?\}/gi, ' ');
  text = text.replace(/\{[\s\S]*?"arguments"[\s\S]*?\}/gi, ' ');

  const filteredLines = text.split('\n').filter((line) => {
    const trimmed = line.trim();
    if (!trimmed) return true;
    if (/^\|.+\|$/.test(trimmed)) return false;
    if (/^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?$/.test(trimmed)) return false;
    if (/^diff --git\b|^@@\s|^\+\+\+\s|^---\s/.test(trimmed)) return false;
    if (/^[+-](?!\s)(?![+-]\s)/.test(trimmed)) return false;
    if (/^\s*(?:[{},]|\[|\])+\s*$/.test(line)) return false;
    if (/^\s*"[^"]+"\s*:/.test(line)) return false;
    if (/Traceback \(most recent call last\)|^\s*at\s+.+:\d+:\d+\)?|React Hook.*changed size between renders|UnhandledPromiseRejection|panic:/i.test(line)) return false;
    if (/^PS\s+[A-Z]:\\.*>|^[A-Z]:\\[^>]+>\s*|^\$\s+\S+|^>\s*(npm|pnpm|yarn|cargo|python|node|git)\s+/i.test(line)) return false;
    if (/^\s*(Exit code|Wall time|Output):/i.test(line)) return false;
    if (/^\s*\[?\d{2}:\d{2}:\d{2}/.test(line)) return false;
    if (/^\s*\d{4}-\d{2}-\d{2}[T\s]/.test(line)) return false;
    if (/^\s*(INFO|WARN|WARNING|ERROR|DEBUG|TRACE)\b[:\s-]/i.test(line)) return false;
    return true;
  });

  return filteredLines.join('\n');
}

function stripSpeechMarkdown(rawText: string): string {
  return rawText
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\*{1,3}([^*\n]+)\*{1,3}/g, '$1')
    .replace(/_{1,3}([^_\n]+)_{1,3}/g, '$1')
    .replace(/#{1,6}\s+/g, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+[.)]\s+/gm, '')
    .replace(/\n{2,}/g, '. ')
    .replace(/\n/g, ' ');
}

function summaryForReasons(reasons: CoeSpeechBlockReason[]): string {
  if (reasons.includes('file_diff')) {
    return 'I have a code change or diff ready in the work panel, so I will summarize it instead of reading it aloud.';
  }
  if (reasons.includes('code_block')) {
    return 'I have code ready in the work panel, so I will keep the spoken version to a plain-language summary.';
  }
  if (reasons.includes('stack_trace')) {
    return 'I found technical error details in the work panel, and I will summarize the issue instead of reading the trace aloud.';
  }
  if (reasons.includes('shell_output') || reasons.includes('long_log')) {
    return 'I have command output or logs in the work panel, and I will only speak the useful summary.';
  }
  if (reasons.includes('raw_json') || reasons.includes('raw_tool_payload')) {
    return 'I have structured tool output in the work panel, and I will not read the raw payload aloud.';
  }
  if (reasons.includes('raw_table')) {
    return 'I have a table in the work panel, and I will summarize the important points out loud.';
  }
  return DEFAULT_FALLBACK;
}

function blockedRatio(originalText: string, speechText: string): number {
  const originalLength = collapseSpeechWhitespace(originalText).length;
  if (originalLength === 0) return 0;
  const speechLength = collapseSpeechWhitespace(speechText).length;
  return Math.max(0, Math.min(1, 1 - speechLength / originalLength));
}

export function applyCoeSpeechPolicy(
  rawText: string,
  options: CoeSpeechPolicyOptions = {},
): CoeSpeechPolicyResult {
  const originalText = rawText ?? '';
  const blockedReasons = classifyCoeSpeechContent(originalText);
  const blocked = blockedReasons.length > 0;
  const maxWords = Math.max(12, options.maxWords ?? 140);
  const spokenSummary = options.fallbackSummary ?? summaryForReasons(blockedReasons);

  let speechText = collapseSpeechWhitespace(stripSpeechMarkdown(stripBlockedSections(originalText)));
  if (blocked) {
    const ratio = blockedRatio(originalText, speechText);
    const mostlyBlocked = ratio >= 0.55 || speechText.length < 28;
    if (mostlyBlocked) {
      speechText = options.streaming ? '' : spokenSummary;
    } else {
      speechText = `${clipWords(speechText, maxWords)} ${summaryForReasons(blockedReasons)}`;
    }
  } else {
    speechText = clipWords(speechText, maxWords);
  }

  speechText = collapseSpeechWhitespace(speechText);
  const postPolicyReasons = classifyCoeSpeechContent(speechText);
  if (postPolicyReasons.length > 0) {
    speechText = options.streaming ? '' : spokenSummary;
  }

  return {
    originalText,
    speechText,
    blocked,
    blockedReasons,
    blockedRatio: blockedRatio(originalText, speechText),
    workChannelRequired: blocked,
    channels: blocked ? ['work', 'speech'] : ['speech'],
    spokenSummary,
  };
}

export function prepareCoeSpeechEventText(rawText: string, options: CoeSpeechPolicyOptions = {}): string {
  return applyCoeSpeechPolicy(rawText, options).speechText;
}

export function buildCoeDualChannelPromptBlock(): string {
  return `\n\n${COE_DUAL_CHANNEL_OUTPUT_GUIDANCE}`;
}
