export const AI_WEBVIEW_OPEN_EVENT = 'aiwebview:open-url';
export const PENDING_AI_WEBVIEW_OPEN_KEY = 'more_ai_pending_webview_open';
export const AI_WEBVIEW_OPEN_TTL_MS = 60_000;

export interface AiWebViewOpenDetail {
  url: string;
  label?: string;
  source?: string;
  at?: number;
}

export function normalizeAiWebViewUrl(url: string | null | undefined): string | null {
  const trimmed = url?.trim();
  if (!trimmed) return null;
  if (!/^https?:\/\//i.test(trimmed)) return null;
  return trimmed;
}

export function clearQueuedAiWebViewOpen(): void {
  try {
    localStorage.removeItem(PENDING_AI_WEBVIEW_OPEN_KEY);
  } catch {
    // localStorage may be unavailable in restricted webview contexts.
  }
}

export function consumeQueuedAiWebViewOpen(now = Date.now()): AiWebViewOpenDetail | null {
  try {
    const raw = localStorage.getItem(PENDING_AI_WEBVIEW_OPEN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AiWebViewOpenDetail;
    const url = normalizeAiWebViewUrl(parsed.url);
    const at = typeof parsed.at === 'number' ? parsed.at : 0;
    if (!url || !at || now - at > AI_WEBVIEW_OPEN_TTL_MS) {
      localStorage.removeItem(PENDING_AI_WEBVIEW_OPEN_KEY);
      return null;
    }
    localStorage.removeItem(PENDING_AI_WEBVIEW_OPEN_KEY);
    return { ...parsed, url, at };
  } catch {
    clearQueuedAiWebViewOpen();
    return null;
  }
}

export function queueAiWebViewOpen(detail: AiWebViewOpenDetail): void {
  const url = normalizeAiWebViewUrl(detail.url);
  if (!url) return;
  const queued: AiWebViewOpenDetail = {
    ...detail,
    url,
    at: Date.now(),
  };

  try {
    localStorage.setItem(PENDING_AI_WEBVIEW_OPEN_KEY, JSON.stringify(queued));
  } catch {
    // The live event still covers the already-mounted AI WebView workspace.
  }

  const dispatch = () => {
    window.dispatchEvent(new CustomEvent<AiWebViewOpenDetail>(AI_WEBVIEW_OPEN_EVENT, { detail: queued }));
  };

  dispatch();
  window.setTimeout(dispatch, 150);
  window.setTimeout(dispatch, 650);
}
