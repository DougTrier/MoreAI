// Intentionally retained: dormant component pending future phase.
// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * modelRatings.ts — Good / Better / Best guidance for API models
 * ==============================================================
 * Maps model name patterns to per-category quality tiers so the UI
 * can show plain-English guidance to users picking models for Chat,
 * Documents, Pictures, or Video.
 */

export type Tier = 'best' | 'better' | 'good' | null;

export interface ModelRatings {
  chat:      Tier;
  documents: Tier;
  pictures:  Tier;
  video:     Tier;
}

// -- Tooltip text per tier per category ---------------------------------------

export const TIER_TOOLTIPS: Record<keyof ModelRatings, Record<NonNullable<Tier>, string>> = {
  chat: {
    best:   'Best for chat — top-tier reasoning, nuanced writing, and complex multi-step tasks. Slower and more expensive than lighter models.',
    better: 'Better for chat — excellent balance of capability and speed. Great for most conversations, coding help, and analysis.',
    good:   'Good for chat — fast and cost-effective for everyday Q&A and simple tasks. Best when speed matters more than depth.',
  },
  documents: {
    best:   'Best for documents — largest context window (200K+ tokens). Ideal for analyzing entire contracts, books, or full codebases in one pass.',
    better: 'Better for documents — large context window (128K tokens). Handles most long reports, PDFs, and multi-document tasks with ease.',
    good:   'Good for documents — moderate context. Handles typical documents and summaries; may need chunking for very long files.',
  },
  pictures: {
    best:   'Best for pictures — advanced visual reasoning: fine detail, complex charts, OCR in images, and nuanced scene description.',
    better: 'Better for pictures — strong image understanding. Accurately analyzes photos, diagrams, charts, and handwritten notes.',
    good:   'Good for pictures — basic image comprehension. Can describe scenes and answer straightforward visual questions.',
  },
  video: {
    best:   'Best for video — understands video content natively, including temporal events and motion across frames.',
    better: 'Better for video — can process video frames and follow scene sequences when given as image sequences.',
    good:   'Good for video — basic video frame comprehension. Works best with short clips and clear visual content.',
  },
};

// -- Rating lookup -------------------------------------------------------------

export function getModelRatings(modelName: string, providerType: string): ModelRatings {
  const n = (modelName ?? '').toLowerCase();
  const p = (providerType ?? '').toLowerCase();

  // -- Anthropic (Claude) ----------------------------------------------------
  if (p === 'anthropic' || n.includes('claude')) {
    if (n.includes('haiku'))
      return { chat: 'good',   documents: 'good',   pictures: 'good',   video: null };
    if (n.includes('sonnet'))
      return { chat: 'better', documents: 'better', pictures: 'better', video: null };
    if (n.includes('opus'))
      return { chat: 'best',   documents: 'best',   pictures: 'best',   video: null };
    return   { chat: 'better', documents: 'better', pictures: 'better', video: null };
  }

  // -- OpenAI ----------------------------------------------------------------
  if (p === 'openai' || p === 'azure_openai' || n.startsWith('gpt') || n.startsWith('o1') || n.startsWith('o3') || n.startsWith('o4')) {
    if (n.includes('mini') || n.includes('nano'))
      return { chat: 'good',   documents: 'good',   pictures: 'good',   video: null };
    if (n === 'gpt-4o' || n.startsWith('gpt-4o-'))
      return { chat: 'better', documents: 'better', pictures: 'better', video: null };
    if (n.includes('o3') || n.includes('o4'))
      return { chat: 'best',   documents: 'best',   pictures: 'best',   video: null };
    if (n.includes('o1'))
      return { chat: 'best',   documents: 'best',   pictures: null,     video: null };
    if (n.includes('gpt-4'))
      return { chat: 'better', documents: 'better', pictures: 'better', video: null };
    return   { chat: 'good',   documents: 'good',   pictures: null,     video: null };
  }

  // -- Google (Gemini) -------------------------------------------------------
  if (p === 'google_ai' || p === 'vertex_ai' || n.includes('gemini')) {
    if (n.includes('flash') || n.includes('nano'))
      return { chat: 'good',   documents: 'good',   pictures: 'good',   video: 'good'   };
    if (n.includes('ultra'))
      return { chat: 'best',   documents: 'best',   pictures: 'best',   video: 'best'   };
    // gemini-pro, gemini-1.5-pro, gemini-2.0-pro, etc.
    return   { chat: 'better', documents: 'better', pictures: 'better', video: 'better' };
  }

  // -- Mistral ---------------------------------------------------------------
  if (p === 'mistral' || n.includes('mistral') || n.includes('mixtral')) {
    if (n.includes('small') || n.includes('7b') || n.includes('nemo'))
      return { chat: 'good',   documents: 'good',   pictures: null,     video: null };
    if (n.includes('large') || n.includes('medium'))
      return { chat: 'better', documents: 'better', pictures: null,     video: null };
    return   { chat: 'good',   documents: 'good',   pictures: null,     video: null };
  }

  // -- Cohere ----------------------------------------------------------------
  if (p === 'cohere' || n.includes('command')) {
    if (n.includes('r-plus') || n.includes('r+') || n.includes('aya'))
      return { chat: 'better', documents: 'best',   pictures: null,     video: null };
    return   { chat: 'good',   documents: 'better', pictures: null,     video: null };
  }

  // -- xAI (Grok) ------------------------------------------------------------
  if (p === 'xai' || n.includes('grok')) {
    if (n.includes('3') || n.includes('heavy'))
      return { chat: 'best',   documents: 'best',   pictures: 'better', video: null };
    return   { chat: 'better', documents: 'better', pictures: 'good',   video: null };
  }

  // -- Meta (Llama via API) --------------------------------------------------
  if (n.includes('llama')) {
    if (n.includes('70b') || n.includes('405b') || n.includes('maverick'))
      return { chat: 'better', documents: 'better', pictures: null,     video: null };
    return   { chat: 'good',   documents: 'good',   pictures: null,     video: null };
  }

  // -- DeepSeek -------------------------------------------------------------
  if (n.includes('deepseek')) {
    if (n.includes('r1') || n.includes('v3'))
      return { chat: 'best',   documents: 'best',   pictures: null,     video: null };
    return   { chat: 'better', documents: 'better', pictures: null,     video: null };
  }

  // Default — show minimal guidance rather than nothing
  return { chat: 'good', documents: 'good', pictures: null, video: null };
}

// -- Helper — filter to only non-null categories -------------------------------

export function ratedCategories(ratings: ModelRatings): Array<{ key: keyof ModelRatings; tier: NonNullable<Tier> }> {
  return (Object.entries(ratings) as Array<[keyof ModelRatings, Tier]>)
    .filter((e): e is [keyof ModelRatings, NonNullable<Tier>] => e[1] !== null)
    .map(([key, tier]) => ({ key, tier }));
}
