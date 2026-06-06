// Intentionally retained: dormant component pending future phase.
// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

export interface ArbitrationPacket {
  userPrompt: string;
  llmResponse: string;
  codeSnippet?: string;
  errors?: string;
  testResults?: string;
  languageHint?: string;
  trimmedTokens: number;
}

export function buildArbitrationPacket(
  lastUserPrompt: string,
  localLlmResponse: string,
  options?: {
    codeSnippet?: string;
    errors?: string;
    testResults?: string;
    languageHint?: string;
  }
): ArbitrationPacket {
  // Strip secrets/API keys (simple regex redaction pass)
  const secretsRegex = /(?:api[_-]?key|bearer\s+token|secret[_-]?key|password)['"\s:=]+[A-Za-z0-9_.-]{16,}/gi;
  
  const safeUserPrompt = lastUserPrompt.replace(secretsRegex, '[REDACTED_SECRET]');
  const safeLlmResponse = localLlmResponse.replace(secretsRegex, '[REDACTED_SECRET]');

  // Trim to <= 1,500 tokens. Using a rough estimation of 4 chars = 1 token.
  // 1500 tokens = ~6000 chars.
  const MAX_CHARS = 6000;
  
  // Allocate space: give prompt 1/3, llm response 2/3 if it exceeds.
  let finalPrompt = safeUserPrompt;
  let finalLlm = safeLlmResponse;
  
  if (finalPrompt.length + finalLlm.length > MAX_CHARS) {
    const promptBudget = Math.min(finalPrompt.length, MAX_CHARS / 3);
    const llmBudget = MAX_CHARS - promptBudget;
    
    if (finalPrompt.length > promptBudget) {
      finalPrompt = finalPrompt.substring(0, promptBudget) + '...[TRIMMED]';
    }
    if (finalLlm.length > llmBudget) {
      finalLlm = finalLlm.substring(0, llmBudget) + '...[TRIMMED]';
    }
  }

  const finalCode = options?.codeSnippet ? options.codeSnippet.replace(secretsRegex, '[REDACTED_SECRET]') : undefined;
  const finalErrors = options?.errors ? options.errors.replace(secretsRegex, '[REDACTED_SECRET]') : undefined;
  const finalTests = options?.testResults ? options.testResults.replace(secretsRegex, '[REDACTED_SECRET]') : undefined;

  const estimatedTokens = Math.ceil((finalPrompt.length + finalLlm.length + (finalCode?.length || 0) + (finalErrors?.length || 0) + (finalTests?.length || 0)) / 4);

  return {
    userPrompt: finalPrompt,
    llmResponse: finalLlm,
    codeSnippet: finalCode,
    errors: finalErrors,
    testResults: finalTests,
    languageHint: options?.languageHint,
    trimmedTokens: estimatedTokens
  };
}
