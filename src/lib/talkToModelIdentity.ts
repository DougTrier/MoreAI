export const OLLAMA_TALK_TO_ID_PREFIX = 'ollama:';
export const LEGACY_OLLAMA_TALK_TO_ID_PREFIX = 'ollama_';

export function encodeOllamaTalkToId(modelName: string): string {
  return `${OLLAMA_TALK_TO_ID_PREFIX}${encodeURIComponent(modelName)}`;
}

export function isOllamaTalkToId(id: string | null | undefined): boolean {
  const value = id ?? '';
  return value.startsWith(OLLAMA_TALK_TO_ID_PREFIX) || value.startsWith(LEGACY_OLLAMA_TALK_TO_ID_PREFIX);
}

export function decodeOllamaTalkToId(id: string): string | null {
  if (id.startsWith(OLLAMA_TALK_TO_ID_PREFIX)) {
    try {
      return decodeURIComponent(id.slice(OLLAMA_TALK_TO_ID_PREFIX.length));
    } catch {
      return null;
    }
  }

  if (id.startsWith(LEGACY_OLLAMA_TALK_TO_ID_PREFIX)) {
    // Backward compatibility for IDs saved before 2026-06-14. This legacy form
    // was lossy for model names containing underscores, so new writes must use
    // encodeOllamaTalkToId instead of this branch.
    return id.slice(LEGACY_OLLAMA_TALK_TO_ID_PREFIX.length).replace(/_/g, ':');
  }

  return null;
}
