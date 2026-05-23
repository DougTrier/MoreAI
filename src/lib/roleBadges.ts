// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * roleBadges.ts — Colosseum Role Badge Constants
 * ================================================
 * Each role a model can earn in the Colosseum has:
 *   icon   — Unicode emoji shown in dropdowns and pill bars
 *   label  — Human-readable role name
 *   color  — Accent color for the badge chip
 *   tip    — Tooltip explaining what the model demonstrated to earn this badge
 *   minCtx — Minimum context window (tokens) a model needs to even be *evaluated*
 *            for this role (not the same as qualifying — Colosseum still decides)
 *
 * Badge icons are deliberately distinct so users can learn them at a glance:
 *   🎼  Conductor       — directs the orchestra
 *   🔍  Reviewer        — scrutiny / inspection
 *   📐  Planner         — blueprints / architecture
 *   💻  Code Specialist — terminal / code
 *   ⚔️  Adversary       — attack / challenge
 *   🧬  Synthesizer     — merge / combine
 */

export interface RoleBadgeMeta {
  icon: string;
  label: string;
  color: string;        // CSS color value
  tip: string;
  minCtx: number;       // minimum context tokens to be eligible for evaluation
}

export const ROLE_BADGES: Record<string, RoleBadgeMeta> = {
  conductor: {
    icon: '🎼',
    label: 'Conductor',
    color: '#f59e0b',   // amber
    tip: 'Colosseum-certified Conductor: proven context retention, routing accuracy, intervention capability, and synthesis across multi-agent sessions.',
    minCtx: 400_000,
  },
  reviewer: {
    icon: '🔍',
    label: 'Reviewer',
    color: '#6366f1',   // indigo
    tip: 'Colosseum-certified Reviewer: consistently catches logic errors, style violations, and security issues in final-pass evaluation.',
    minCtx: 32_000,
  },
  planner: {
    icon: '📐',
    label: 'Planner',
    color: '#10b981',   // emerald
    tip: 'Colosseum-certified Planner: produces coherent multi-step roadmaps and task lists with accurate dependency ordering.',
    minCtx: 64_000,
  },
  code_specialist: {
    icon: '💻',
    label: 'Code Specialist',
    color: '#3b82f6',   // blue
    tip: 'Colosseum-certified Code Specialist: high accuracy on code generation, debugging, and refactoring benchmarks.',
    minCtx: 16_000,
  },
  adversary: {
    icon: '⚔️',
    label: 'Adversary',
    color: '#ef4444',   // red
    tip: 'Colosseum-certified Adversary: effective at red-teaming, finding edge cases, and probing for security vulnerabilities.',
    minCtx: 32_000,
  },
  synthesizer: {
    icon: '🧬',
    label: 'Synthesizer',
    color: '#8b5cf6',   // violet
    tip: 'Colosseum-certified Synthesizer: merges divergent agent outputs into a coherent, non-contradictory final answer.',
    minCtx: 64_000,
  },
};

/** All defined role keys in display order. */
export const ALL_ROLES = Object.keys(ROLE_BADGES) as (keyof typeof ROLE_BADGES)[];

/**
 * Returns the badge icon string(s) for a model, joined and ready to prepend to
 * a display name.  e.g.  "🎼📐 Claude Opus 4.7"
 *
 * @param roleBadges  - the role_badges array from ModelRecord
 * @param limit       - max badges to show (default: all)
 */
export function badgePrefix(roleBadges: string[], limit = 99): string {
  const icons = roleBadges
    .filter(r => ROLE_BADGES[r])
    .slice(0, limit)
    .map(r => ROLE_BADGES[r].icon);
  return icons.length > 0 ? icons.join('') + ' ' : '';
}

/**
 * Default threshold for every role (used client-side when DB row is absent).
 */
export const DEFAULT_THRESHOLD = 0.75;
