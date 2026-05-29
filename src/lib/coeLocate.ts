// COE-3-3: Element locator utility
// Resolves a CSS selector, aria-label, or button text content to viewport center coords.

export function coeLocate(selector: string): { x: number; y: number } | null {
  try {
    let el: Element | null = null;

    // 1. Try as a CSS selector
    try { el = document.querySelector(selector); } catch { /* invalid syntax */ }

    // 2. Try by aria-label (exact match)
    if (!el) {
      el = document.querySelector(`[aria-label="${selector}"]`);
    }

    // 3. Try by visible text content — strip surrounding quotes first
    if (!el) {
      const needle = selector.replace(/^["']|["']$/g, '').toLowerCase();
      const candidates = Array.from(
        document.querySelectorAll('button, [role="tab"], [role="button"], a, label')
      );
      el = candidates.find(
        b => b.textContent?.trim().toLowerCase().includes(needle)
      ) ?? null;
    }

    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return null;
    return {
      x: Math.round(rect.left + rect.width / 2),
      y: Math.round(rect.top + rect.height / 2),
    };
  } catch { return null; }
}

/**
 * Extract `[POINT: selector]` directives from an AI response.
 * Returns the cleaned text (directives stripped) and the list of selectors found.
 */
export function extractPointDirectives(text: string): {
  clean: string;
  selectors: string[];
} {
  const selectors: string[] = [];
  const clean = text
    .replace(/\[POINT:\s*([^\]]+)\]/g, (_, sel: string) => {
      selectors.push(sel.trim());
      return '';
    })
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
  return { clean, selectors };
}
