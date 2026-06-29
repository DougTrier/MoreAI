// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

export type ErrorCategory =
  | 'timeout' | 'auth' | 'rate_limit' | 'network'
  | 'not_found' | 'loading' | 'server_error' | 'cancelled' | 'unknown';

export interface ClassifiedError {
  category: ErrorCategory;
  label: string;
  detail: string;
  retryable: boolean;
  suggestion: string;
}

export function classifyError(raw: string): ClassifiedError {
  const msg = raw.toLowerCase();

  if (msg.includes('timeout') || msg.includes('timed out')) {
    return { category: 'timeout', label: 'Request timed out', detail: raw, retryable: true,
      suggestion: 'The model took too long to respond. Retry, or switch to a faster model.' };
  }
  if (msg.includes('401') || msg.includes('unauthorized') || msg.includes('api key') || msg.includes('authentication') || msg.includes('invalid key')) {
    return { category: 'auth', label: 'Authentication failed', detail: raw, retryable: false,
      suggestion: 'Check your API key in Settings → Services.' };
  }
  if (msg.includes('429') || msg.includes('rate limit') || msg.includes('too many requests') || msg.includes('quota')) {
    return { category: 'rate_limit', label: 'Rate limit reached', detail: raw, retryable: true,
      suggestion: 'You\'ve hit the provider\'s rate limit. Wait a moment, then retry.' };
  }
  if (msg.includes('cannot reach') || msg.includes('connection refused') || msg.includes('econnrefused') || msg.includes('network') || msg.includes('localhost') || msg.includes('is it running')) {
    return { category: 'network', label: 'Model unreachable', detail: raw, retryable: true,
      suggestion: 'The local server is not running. Start it in Settings → Services or use the Ollama toggle in the header.' };
  }
  if (msg.includes('404') || msg.includes('not found') || msg.includes('model not found') || msg.includes('unknown model')) {
    return { category: 'not_found', label: 'Model not found', detail: raw, retryable: false,
      suggestion: 'This model may not be installed. Pull it from the Model Registry or Settings → Services.' };
  }
  if (msg.includes('loading model') || msg.includes('unavailable_error')) {
    return { category: 'loading', label: 'Model is still loading', detail: raw, retryable: true,
      suggestion: 'The local runtime is loading this model into RAM or VRAM. Wait a moment, then retry. Large GGUF models can take a minute or more the first time.' };
  }
  if (msg.includes('500') || msg.includes('502') || msg.includes('503') || msg.includes('server error') || msg.includes('internal error')) {
    return { category: 'server_error', label: 'Server error', detail: raw, retryable: true,
      suggestion: 'The provider returned a server error. Retry in a moment.' };
  }
  if (msg.includes('cancel') || msg.includes('aborted')) {
    return { category: 'cancelled', label: 'Request cancelled', detail: raw, retryable: true,
      suggestion: '' };
  }
  return { category: 'unknown', label: 'Request failed', detail: raw, retryable: true,
    suggestion: 'An unexpected error occurred. Retry or attach Debug Context for more detail.' };
}
