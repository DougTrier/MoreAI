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
    tabs: ['chat', 'webview', 'growth', 'voice', 'music', 'knowledge', 'translation', 'metrics', 'ai', 'openrouter', 'settings', 'manual'],
    defaultTab: 'chat',
  },
  {
    id: 'engineering',
    icon: '⚙️',
    label: 'Engineering',
    sub: 'Pipelines · Agents · Ops',
    tabs: ['chat', 'webview', 'orchestra', 'swarm', 'execution', 'scheduler', 'agent', 'apps', 'multiapp', 'adversary', 'bridge', 'mcp', 'emailrep', 'metrics', 'ai', 'openrouter', 'settings', 'manual'],
    defaultTab: 'orchestra',
  },
  {
    id: 'programming',
    icon: '💻',
    label: 'Programming',
    sub: 'IDE · Skills · Code',
    tabs: ['chat', 'webview', 'ide', 'skills', 'execution', 'agent', 'apps', 'multiapp', 'adversary', 'mcp', 'emailrep', 'openrouter', 'ai', 'metrics', 'settings', 'manual'],
    defaultTab: 'ide',
  },
  {
    id: 'creator',
    icon: '🎨',
    label: 'Creator',
    sub: 'Music · Voice · Video',
    tabs: ['chat', 'webview', 'music', 'voice', 'knowledge', 'apps', 'metrics', 'ai', 'openrouter', 'settings', 'manual'],
    defaultTab: 'music',
  },
  {
    id: 'research',
    icon: '🔬',
    label: 'Research',
    sub: 'RAG · Analysis · Translate',
    tabs: ['chat', 'webview', 'knowledge', 'translation', 'bridge', 'mcp', 'emailrep', 'metrics', 'ai', 'openrouter', 'settings', 'manual'],
    defaultTab: 'chat',
  },
  {
    id: 'business',
    icon: '📊',
    label: 'Business',
    sub: 'Growth · Analytics · Strategy',
    tabs: ['chat', 'webview', 'growth', 'knowledge', 'translation', 'emailrep', 'metrics', 'ai', 'openrouter', 'settings', 'manual'],
    defaultTab: 'chat',
  },
  {
    id: 'product',
    icon: '🗂️',
    label: 'Product',
    sub: 'Strategy · Roadmap · Write',
    tabs: ['chat', 'webview', 'knowledge', 'growth', 'translation', 'metrics', 'ai', 'openrouter', 'settings', 'manual'],
    defaultTab: 'chat',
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

