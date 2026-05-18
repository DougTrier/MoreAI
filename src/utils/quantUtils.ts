// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

export interface QuantInfo {
  label: string; // "Q4", "Q5", "Q6", "Q8", "FP16"
  bits: number;  // 4, 5, 6, 8, 16
}

/**
 * Parse quantization level from an Ollama model name string.
 * Returns null when no explicit quantization tag is present.
 *
 * Handles: q4_K_M, q4_0, q5_K_M, q5_K_S, q6_K, q8_0, f16
 * Skips:   model family names like "qwen" (q followed by a letter, not a digit)
 */
export function parseQuant(modelName: string): QuantInfo | null {
  const lower = modelName.toLowerCase();

  // FP16 — full 16-bit float
  if (/[-:_.]f16/.test(lower)) return { label: 'FP16', bits: 16 };

  // q followed by 1-2 digits (q4, q5, q6, q8 etc.)
  // qwen/qwq family names start with q+letter so they never match q+digit
  const m = lower.match(/q(\d{1,2})/);
  if (!m) return null;

  const bits = parseInt(m[1], 10);
  if (bits < 2 || bits > 8) return null; // valid Ollama quant range

  return { label: `Q${bits}`, bits };
}

/** CSS class suffix for a quant badge, e.g. "q4", "q8", "fp16" */
export function quantClass(q: QuantInfo): string {
  return q.label.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Detect BitNet 1.58b architecture models.
 * Rule: returns true if the model name contains 'bitnet' or 'b1.58'
 */
export function isBitNet(modelName: string): boolean {
  const lower = modelName.toLowerCase();
  return lower.includes('bitnet') || lower.includes('b1.58') || lower.includes('trilm') || lower.includes('tq1_0') || lower.includes('tq2_0');
}
