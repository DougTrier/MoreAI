// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import './AgentsHubWorkspace.css';

interface AgentsHubWorkspaceProps {
  onNavigate: (tab: string) => void;
}

interface HubCard {
  tab: string;
  icon: string;
  title: string;
  sub: string;
  description: string;
  accent: string;
  tooltip: string;
}

const CARDS: HubCard[] = [
  {
    tab: 'ai',
    icon: '🔌',
    title: 'Connect AI',
    sub: 'Model Registry',
    description: 'Configure cloud and API model connections. Add keys for Anthropic, OpenAI, DeepSeek, Google, and more.',
    accent: '#7c6af7',
    tooltip: 'Connect AI — add API keys for Anthropic, OpenAI, Google, DeepSeek, and more',
  },
  {
    tab: 'openrouter',
    icon: '🌐',
    title: 'Browse Models',
    sub: 'OpenRouter',
    description: 'Browse 200+ AI models from the OpenRouter marketplace. Add models to Chat, manage your API key.',
    accent: '#3b82f6',
    tooltip: 'OpenRouter — browse 200+ models from the marketplace and add them to Chat',
  },
  {
    tab: 'bridge',
    icon: '🌉',
    title: 'Bridge Agent',
    sub: 'Distributed',
    description: 'Run a local relay node or connect to remote bridge nodes across your LAN for distributed inference.',
    accent: '#10b981',
    tooltip: 'Bridge Agent — run a distributed inference relay node on your LAN',
  },
  {
    tab: 'mcp',
    icon: '🔧',
    title: 'MCP Servers',
    sub: 'Tool Integrations',
    description: 'Connect agents to external MCP tools: databases, APIs, GitHub, Slack, and web search.',
    accent: '#f59e0b',
    tooltip: 'MCP Servers — connect agents to external tools: databases, GitHub, Slack, web search',
  },
  {
    tab: 'apps',
    icon: '📦',
    title: 'Ext. Apps',
    sub: 'App Registry',
    description: 'Authorize external desktop applications as governed workers in your AI pipeline.',
    accent: '#ec4899',
    tooltip: 'External Apps — authorize desktop apps (FFmpeg, Blender, etc.) as governed AI pipeline workers',
  },
  {
    tab: 'metrics',
    icon: '📊',
    title: 'Usage & Cost',
    sub: 'Metrics',
    description: 'View token usage, latency, cost estimates, and model performance across all sessions.',
    accent: '#06b6d4',
    tooltip: 'Usage & Cost — view token usage, latency, cost estimates, and model performance across all sessions',
  },
];

export default function AgentsHubWorkspace({ onNavigate }: AgentsHubWorkspaceProps) {
  return (
    <div className="agents-hub">
      <div className="agents-hub-header">
        <h2 className="agents-hub-title">Agents &amp; Models</h2>
        <p className="agents-hub-subtitle">Configure AI connections, integrations, and monitor usage</p>
      </div>

      <div className="agents-hub-grid">
        {CARDS.map(card => (
          <button
            key={card.tab}
            className="agents-hub-card"
            style={{ '--card-accent': card.accent } as React.CSSProperties}
            onClick={() => onNavigate(card.tab)}
            title={card.tooltip}
          >
            <div className="agents-hub-card-icon">{card.icon}</div>
            <div className="agents-hub-card-body">
              <div className="agents-hub-card-title">{card.title}</div>
              <div className="agents-hub-card-sub">{card.sub}</div>
              <div className="agents-hub-card-desc">{card.description}</div>
            </div>
            <div className="agents-hub-card-arrow">→</div>
          </button>
        ))}
      </div>
    </div>
  );
}
