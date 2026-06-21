// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

export type RoleId =
  | 'marketing'
  | 'engineering'
  | 'programming'
  | 'creator'
  | 'research'
  | 'business'
  | 'product'
  | 'everything';

export interface Role {
  id: RoleId;
  icon: string;
  label: string;
  sub: string;
  /** Tab IDs visible to this role. Empty array = all tabs. */
  tabs: string[];
  defaultTab: string;
}

export const ROLES: Role[] = [
  {
    id: 'marketing',
    icon: '📣',
    label: 'Marketing',
    sub: 'Content · Growth · Brand',
    tabs: ['chat', 'webview', 'colosseum', 'growth', 'voice', 'music', 'knowledge', 'translation', 'metrics', 'ai', 'openrouter', 'settings', 'manual'],
    defaultTab: 'growth',
  },
  {
    id: 'engineering',
    icon: '⚙️',
    label: 'Engineering',
    sub: 'Pipelines · Agents · Ops',
    tabs: ['chat', 'webview', 'colosseum', 'orchestra', 'swarm', 'execution', 'scheduler', 'agent', 'apps', 'multiapp', 'adversary', 'bridge', 'mcp', 'emailrep', 'metrics', 'ai', 'openrouter', 'settings', 'manual'],
    defaultTab: 'orchestra',
  },
  {
    id: 'programming',
    icon: '💻',
    label: 'Programming',
    sub: 'IDE · Skills · Code',
    tabs: ['chat', 'webview', 'colosseum', 'ide', 'skills', 'execution', 'agent', 'apps', 'multiapp', 'adversary', 'mcp', 'emailrep', 'openrouter', 'ai', 'metrics', 'settings', 'manual'],
    defaultTab: 'ide',
  },
  {
    id: 'creator',
    icon: '🎨',
    label: 'Creator',
    sub: 'Music · Voice · Video',
    tabs: ['chat', 'webview', 'colosseum', 'music', 'voice', 'editor', 'piceditor', 'growth', 'doccreator', 'docextractor', 'knowledge', 'apps', 'metrics', 'ai', 'openrouter', 'settings', 'manual'],
    defaultTab: 'music',
  },
  {
    id: 'research',
    icon: '🔬',
    label: 'Research',
    sub: 'RAG · Analysis · Translate',
    tabs: ['chat', 'webview', 'colosseum', 'knowledge', 'translation', 'bridge', 'mcp', 'emailrep', 'metrics', 'ai', 'openrouter', 'settings', 'manual'],
    defaultTab: 'knowledge',
  },
  {
    id: 'business',
    icon: '📊',
    label: 'Business',
    sub: 'Growth · Analytics · Strategy',
    tabs: ['chat', 'webview', 'colosseum', 'growth', 'knowledge', 'translation', 'emailrep', 'metrics', 'ai', 'openrouter', 'settings', 'manual'],
    defaultTab: 'metrics',
  },
  {
    id: 'product',
    icon: '🗂️',
    label: 'Product',
    sub: 'Strategy · Roadmap · Write',
    tabs: ['chat', 'webview', 'colosseum', 'doccreator', 'knowledge', 'growth', 'translation', 'metrics', 'ai', 'openrouter', 'settings', 'manual'],
    defaultTab: 'doccreator',
  },
  {
    id: 'everything',
    icon: '🚀',
    label: 'Everything',
    sub: 'All features unlocked',
    tabs: [],
    defaultTab: 'chat',
  },
];

export function getRoleById(id: RoleId | null): Role {
  return ROLES.find(r => r.id === id) ?? ROLES[ROLES.length - 1];
}
