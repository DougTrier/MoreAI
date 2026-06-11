// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect, useRef, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { canUseTauriInvoke, listen } from '../lib/tauriEvents';
import { useTranslation } from '../i18n';
import './ManualAgentPanel.css';

interface AgentAction {
  action_type: string;
  payload: string;
}

interface AgentMessage {
  id: string;
  role: 'user' | 'agent';
  text: string;
  actions?: AgentAction[];
}

interface Props {
  onNavigate: (tab: string, section?: string) => void;
  activeTabContext?: string; // e.g., the last non-manual tab they were on
  isActive?: boolean;
}

let _mid = 0;
const nextMsgId = () => String(++_mid);

export default function ManualAgentPanel({ onNavigate, activeTabContext = 'manual', isActive = false }: Props) {
  const { t } = useTranslation();
  const [messages, setMessages] = useState<AgentMessage[]>([]);
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  const localizeAgentText = useCallback((text: string): string => {
    if (text.includes("I'm the Manual Agent. I'm here if you have questions about this screen.")) {
      return t('manualpanel.greeting', "I'm the Manual Agent. I'm here if you have questions about this screen.");
    }
    return text;
  }, [t]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  // Register listener exactly once — no re-registration on context changes
  useEffect(() => {
    const unl = listen<{ tab: string; suggestion: string }>('manual:suggestion', e => {
      setMessages(prev => [
        ...prev,
        { id: nextMsgId(), role: 'agent', text: localizeAgentText(e.payload.suggestion) },
      ]);
    });
    return () => { unl.then(f => f()); };
  }, [localizeAgentText]);

  // Send proactive greeting only when the panel becomes visible — clears stale messages each open
  useEffect(() => {
    if (!isActive) return;
    setMessages([]);
    if (!canUseTauriInvoke()) return;
    invoke('emit_proactive_suggestion', { tabId: activeTabContext }).catch(console.error);
  }, [isActive]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSend = async () => {
    if (!input.trim()) return;

    const userMsg: AgentMessage = {
      id: nextMsgId(),
      role: 'user',
      text: input.trim()
    };

    setMessages(prev => [...prev, userMsg]);
    setInput('');
    setIsLoading(true);

    if (!canUseTauriInvoke()) {
      setIsLoading(false);
      return;
    }

    try {
      const tabContext = await invoke('get_current_tab_context', { tabId: activeTabContext });
      const res: any = await invoke('chat_with_manual', {
        query: userMsg.text,
        tabContext
      });

      setMessages(prev => [
        ...prev,
        {
          id: nextMsgId(),
          role: 'agent',
          text: localizeAgentText(res.text),
          actions: res.actions
        }
      ]);
    } catch (e) {
      setMessages(prev => [
        ...prev,
        {
          id: nextMsgId(),
          role: 'agent',
          text: t('manualpanel.error', 'Error communicating with manual agent: {{error}}').replace('{{error}}', String(e))
        }
      ]);
    } finally {
      setIsLoading(false);
    }
  };

  const executeAction = (action: AgentAction) => {
    if (action.action_type === 'OPEN_TAB') {
      const validTabs = ['p2p', 'webview', 'colosseum', 'journal', 'briefing', 'chat', 'ide', 'ai', 'music', 'voice', 'skills', 'growth', 'knowledge', 'translation', 'bridge', 'mcp', 'metrics', 'settings', 'manual', 'openrouter', 'orchestra', 'swarm', 'execution', 'scheduler', 'agent', 'apps', 'multiapp', 'adversary', 'webagent', 'docextractor', 'doccreator', 'piceditor', 'emailrep', 'folderwatchers', 'playbooks', 'agents', 'catalog', 'editor'];
      if (validTabs.includes(action.payload)) {
        onNavigate(action.payload);
      } else {
        alert(t('manualpanel.openTabUnavailable', "Cannot open tab '{{tab}}': feature unavailable.").replace('{{tab}}', action.payload));
      }
    } else if (action.action_type === 'BUILD_PIPELINE') {
      alert(t('manualpanel.pipelineUnavailable', 'Agent initiated BUILD_PIPELINE payload: {{payload}} (Pipeline builder is currently unavailable)').replace('{{payload}}', action.payload));
    } else if (action.action_type === 'RUN_PIPELINE') {
      alert(t('manualpanel.runPipeline', 'Agent initiated RUN_PIPELINE payload: {{payload}}').replace('{{payload}}', action.payload));
    }
  };

  return (
    <div className="manual-agent-panel">
      <div className="map-header">
        <h3>{t('manualpanel.title', 'Manual Expert Agent')}</h3>
        <p>{t('manualpanel.subtitle', 'Context-aware troubleshooting & setup')}</p>
      </div>

      <div className="map-messages">
        {messages.length === 0 && (
          <div className="map-empty">
            {t('manualpanel.empty', 'Ask me anything about More AI! I can read the manuals and check your current UI state.')}
          </div>
        )}
        {messages.map(msg => (
          <div key={msg.id} className={`map-msg map-msg-${msg.role}`}>
            <div className="map-msg-text">{msg.text}</div>
            {msg.actions && msg.actions.length > 0 && (
              <div className="map-msg-actions">
                {msg.actions.map((act, i) => (
                  <button key={i} onClick={() => executeAction(act)}>
                    {t('manualpanel.execute', 'Execute')} {act.action_type.replace('_', ' ')}
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
        {isLoading && (
          <div className="map-msg map-msg-agent map-loading">
            <span className="dot"></span>
            <span className="dot"></span>
            <span className="dot"></span>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      <div className="map-input-area">
        <input
          type="text"
          placeholder={t('manualpanel.inputPlaceholder', 'e.g., Can More AI do X? or How do I fix...')}
          value={input}
          onChange={e => setInput(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && handleSend()}
          disabled={isLoading}
        />
        <button onClick={handleSend} disabled={isLoading || !input.trim()}>
          {t('manualpanel.send', 'Send')}
        </button>
      </div>
    </div>
  );
}
