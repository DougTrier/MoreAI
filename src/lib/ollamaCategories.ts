// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * ollamaCategories.ts — Model category pattern matching for local Ollama models
 * ==============================================================================
 * Maps installed Ollama model names to the 6 capability categories used in
 * the Chat model bar (Phase 10A). Matching is by substring/prefix on the
 * lowercased model name. A model may match multiple categories; callers should
 * show it in all matching categories.
 *
 * Categories: Chat | Pictures | Video | Music | Documents | Code
 */

export type ModelCategory = 'chat' | 'pictures' | 'video' | 'music' | 'documents' | 'code';

export interface OllamaLocalModel {
  name: string;
  size_bytes: number;
  modified_at: string;
}

/** Patterns that signal a model fits a given category. */
const CATEGORY_PATTERNS: Record<ModelCategory, string[]> = {
  chat: [
    'llama', 'mistral', 'gemma', 'phi', 'qwen', 'falcon', 'vicuna', 'orca',
    'neural', 'nous', 'hermes', 'solar', 'openhermes', 'dolphin', 'mixtral',
    'smollm', 'tinyllama', 'yi:', 'deepseek:', 'command',
  ],
  pictures: [
    'llava', 'moondream', 'bakllava', 'cogvlm', 'minicpm-v', 'bunny',
    'vision', 'vl:', '-vl', 'qwen-vl', 'internvl',
  ],
  video: [
    // Phase 10: text-assist models for video scripting — no local generator yet
    'llama', 'mistral', 'gemma', 'qwen',
  ],
  music: [
    // Phase 10: text-assist models for lyrics/composition — no local generator yet
    'llama', 'mistral', 'gemma', 'qwen',
  ],
  documents: [
    'longllama', 'yarn', 'context', 'mistral-nemo', 'gemma-long',
    'longchat', 'longalign', 'unlimited', 'notux', 'notus',
  ],
  code: [
    'codellama', 'deepseek-coder', 'starcoder', 'codegemma', 'codeqwen',
    'qwen2.5-coder', 'wizardcoder', 'phind', 'magicoder', 'opencoder',
    'granite-code', 'codestral', 'stable-code', 'code:', ':code',
  ],
};

/**
 * Returns true if `modelName` matches any pattern for the given category.
 * Matching is case-insensitive substring search.
 */
export function modelMatchesCategory(modelName: string, category: ModelCategory): boolean {
  const lower = modelName.toLowerCase();
  return CATEGORY_PATTERNS[category].some(p => lower.includes(p.toLowerCase()));
}

/**
 * Returns all categories that the given model name matches.
 * Chat is the fallback — if no specific category matches, the model is chat-capable.
 */
export function categorizModel(modelName: string): ModelCategory[] {
  const categories: ModelCategory[] = [];

  for (const cat of Object.keys(CATEGORY_PATTERNS) as ModelCategory[]) {
    if (cat === 'chat' || cat === 'video' || cat === 'music') continue; // handled separately
    if (modelMatchesCategory(modelName, cat)) {
      categories.push(cat);
    }
  }

  // Video and Music: text-assist only in Phase 10 — all chat-capable models qualify
  categories.push('video');
  categories.push('music');

  // Pictures: vision models only
  if (modelMatchesCategory(modelName, 'pictures')) {
    categories.push('pictures');
  }

  // Chat: everything is chat-capable by default
  categories.push('chat');

  // Deduplicate while preserving order
  return [...new Set(categories)];
}

/**
 * Filters a list of local models to those matching a specific category.
 */
export function modelsForCategory(
  models: OllamaLocalModel[],
  category: ModelCategory,
): OllamaLocalModel[] {
  if (category === 'chat') {
    // All models can do chat — show all
    return models;
  }
  return models.filter(m => modelMatchesCategory(m.name, category));
}

/** Human-readable label for each category used in the model bar. */
export const CATEGORY_LABELS: Record<ModelCategory, string> = {
  chat:      'Chat',
  pictures:  'Pictures',
  video:     'Video',
  music:     'Music',
  documents: 'Documents',
  code:      'Code',
};

