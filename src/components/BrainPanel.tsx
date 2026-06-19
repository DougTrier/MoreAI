// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * BrainPanel.tsx — Central Brain
 * ================================
 * A persistent floating panel accessible from any tab. Has full awareness
 * of all tab contexts and can dispatch actions across the application.
 * Uses the same execute_prompt backend as Chat and IDE.
 */

import { useState, useEffect, useRef, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '../lib/tauriEvents';
import { useBrain, type BrainAction } from '../lib/brainContext';
import { buildFullNavGuide } from '../lib/uiMap';
import type { ModelRecord } from '../types/models';
import { filterSelectableModels } from '../lib/modelUtils';
import './BrainPanel.css';
import { useTranslation } from '../i18n';

interface BrainMessage {
  id: string;
  role: 'user' | 'assistant';
  modelId?: string;
  modelName?: string;
  content: string;
  streaming: boolean;
  actions?: ParsedAction[];
}

interface ParsedAction {
  raw: string;
  label: string;
  action: BrainAction;
}

function parseActions(text: string): ParsedAction[] {
  const results: ParsedAction[] = [];
  const regex = /\[ACTION:\s*([^\]]+)\]/g;
  let match;
  while ((match = regex.exec(text)) !== null) {
    const raw = match[0];
    const directive = match[1].trim();
    const [cmd, ...args] = directive.split(':');
    const arg = args.join(':').trim();
    if (cmd === 'navigate' && arg) {
      results.push({ raw, label: `→ Go to ${arg}`, action: { type: 'navigate', tab: arg } });
    } else if (cmd === 'music' && args[0] === 'generate' && arg) {
      const prompt = args.slice(1).join(':').trim();
      results.push({ raw, label: `♪ Generate: "${prompt}"`, action: { type: 'music:generate', prompt } });
    } else if (cmd === 'chat' && args[0] === 'continue') {
      results.push({ raw, label: `↩ Continue Chat`, action: { type: 'chat:continue' } });
    } else if (cmd === 'ide' && args[0] === 'continue') {
      results.push({ raw, label: `↩ Continue IDE`, action: { type: 'ide:continue' } });
    }
  }
  return results;
}

function stripActionTags(text: string): string {
  return text.replace(/\[ACTION:[^\]]+\]/g, '').trim();
}

interface BrainPanelProps {
  isOpen: boolean;
  onClose: () => void;
  onNavigate: (tab: string) => void;
}

export default function BrainPanel({ isOpen, onClose, onNavigate }: BrainPanelProps) {
  const { t } = useTranslation();
  const { buildContextString, dispatchAction } = useBrain();

  const [allModels, setAllModels] = useState<ModelRecord[]>([]);
  const [selectedModelIds, setSelectedModelIds] = useState<Set<string>>(new Set());
  const [messages, setMessages] = useState<BrainMessage[]>([]);
  const [inputText, setInputText] = useState('');
  const [isExecuting, setIsExecuting] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const [contextSnap, setContextSnap] = useState('');

  const [autoContinue, setAutoContinue] = useState(false);
  const autoContinueRef = useRef(false);
  const toggleAutoContinue = () => {
    const next = !autoContinueRef.current;
    autoContinueRef.current = next;
    setAutoContinue(next);
  };

  const activeSessionIdRef = useRef<string | null>(null);
  const activeModelIdsRef = useRef<string[]>([]);
  const historyRef = useRef<{ role: string; content: string }[]>([]);
  const currentResponsesRef = useRef<Map<string, string>>(new Map());
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const load = () => invoke<ModelRecord[]>('list_models')
      // Central Brain sends normal chat prompts. Keep its defaults on the same
      // runnable selector as Chat so hidden/offline provider rows cannot be chosen.
      .then(ms => setAllModels(filterSelectableModels(ms, { purpose: 'chat' })))
      .catch(console.error);
    load();
    const unsub = listen('models:updated', load);
    return () => { unsub.then(f => f()); };
  }, []);

  // Default: select all online API models
  useEffect(() => {
    if (allModels.length === 0) return;
    setSelectedModelIds(prev => {
      if (prev.size > 0) return prev;
      const online = allModels.filter(m => m.source_class === 'online_api');
      return new Set(online.length > 0 ? online.map(m => m.id) : [allModels[0].id]);
    });
  }, [allModels]);

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [messages]);

  const activeModelIds = allModels.filter(m => selectedModelIds.has(m.id)).map(m => m.id);

  const handleFireAction = (action: BrainAction) => {
    if (action.type === 'navigate') onNavigate(action.tab);
    dispatchAction(action);
  };

  const handleContinue = useCallback(() => handleSendWithPrompt('__CONTINUE__'), []);

  const handleSend = () => handleSendWithPrompt(inputText);

  const handleSendWithPrompt = async (overridePrompt: string) => {
    const isContinue = overridePrompt === '__CONTINUE__';
    if (!isContinue && !overridePrompt.trim()) return;
    if (activeModelIds.length === 0 || isExecuting) return;

    const contextString = buildContextString();
    if (contextString) setContextSnap(contextString);

    const executionPrompt = isContinue
      ? 'Continue your analysis and planning. Build on what was just discussed.'
      : overridePrompt.trim();

    try {
      const sessionId = 'brain_' + crypto.randomUUID();
      const challenge = await invoke<{ nonce: string; antigravity_hash: string; expires_at: string }>(
        'issue_antigravity_challenge', { sessionId }
      );
      const complianceBlock = 'ANTIGRAVITY_COMPLIANCE:' + JSON.stringify({
        acknowledged: true,
        nonce: challenge.nonce,
        antigravity_hash: challenge.antigravity_hash,
        session_id: sessionId,
        timestamp: new Date().toISOString(),
      });

      const brainSystemPrompt = `You are the Central Brain of More AI by Trier OS — a persistent AI orchestrator with full awareness of the entire application. You are embedded in "More AI by Trier OS", a local-first AI desktop application installed on the user's computer.

OPEN TAB CONTEXT:
${contextString || 'No tab context available yet.'}

You can control the application by including action directives anywhere in your response:
- Switch to any tab: [ACTION: navigate:TABID] — valid tab IDs: chat | ide | skills | orchestra | swarm | scheduler | multiapp | folderwatchers | playbooks | colosseum | webview | p2p | music | voice | docextractor | editor | growth | agents | catalog | settings | emailrep | manual | metrics | execution | adversary
- Continue Chat models: [ACTION: chat:continue]
- Continue IDE models: [ACTION: ide:continue]
- Generate music: [ACTION: music:generate:your prompt here]

Use these when it makes sense to take action, not just to describe actions. You may include multiple directives.
Respond conversationally and helpfully. You have full knowledge of every tab and feature in the app.
${buildFullNavGuide()}`;

      const historySnapshot = historyRef.current.slice(-10);
      historyRef.current.push({ role: 'user', content: executionPrompt });
      currentResponsesRef.current = new Map();
      activeModelIdsRef.current = [...activeModelIds];

      const userMsg: BrainMessage = {
        id: `${sessionId}:user`,
        role: 'user',
        content: isContinue ? '↩ continuing…' : executionPrompt,
        streaming: false,
      };
      const placeholders: BrainMessage[] = activeModelIds.map(mid => ({
        id: `${sessionId}:${mid}`,
        role: 'assistant',
        modelId: mid,
        modelName: allModels.find(m => m.id === mid)?.display_name,
        content: '',
        streaming: true,
      }));
      setMessages(prev => [...prev, userMsg, ...placeholders]);

      await invoke('execute_prompt', {
        input: {
          prompt: executionPrompt,
          model_ids: activeModelIds,
          context_files: null,
          images: null,
          session_id: sessionId,
          compliance_block: complianceBlock,
          history: historySnapshot.length > 0 ? historySnapshot : null,
          conversation_id: null,
          system_prompt_override: brainSystemPrompt,
        }
      });

      activeSessionIdRef.current = sessionId;
      setIsExecuting(true);
      if (!isContinue) setInputText('');

      // Stream listeners
      const modelIds = [...activeModelIds];
      let remaining = modelIds.length;

      const markDone = (mid: string) => {
        setMessages(prev => prev.map(m =>
          m.id === `${sessionId}:${mid}`
            ? { ...m, streaming: false, actions: parseActions(m.content) }
            : m
        ));
        remaining -= 1;
        if (remaining <= 0) {
          // Build history entry
          if (modelIds.length === 1) {
            const text = currentResponsesRef.current.get(modelIds[0])?.trim();
            if (text) historyRef.current.push({ role: 'assistant', content: stripActionTags(text) });
          } else {
            const combined = modelIds
              .map(id => {
                const name = allModels.find(m => m.id === id)?.display_name ?? id;
                const text = currentResponsesRef.current.get(id)?.trim();
                return text ? `[${name}]: ${stripActionTags(text)}` : null;
              })
              .filter((t): t is string => t !== null)
              .join('\n\n---\n\n');
            if (combined) historyRef.current.push({ role: 'assistant', content: combined });
          }
          setIsExecuting(false);
          activeSessionIdRef.current = null;
          if (autoContinueRef.current && modelIds.length > 1) {
            setTimeout(() => handleContinue(), 800);
          }
        }
      };

      const unlisteners = modelIds.flatMap(mid => [
        listen(`stream:chunk:${sessionId}:${mid}`, (event: any) => {
          const chunk: string = event.payload?.chunk ?? '';
          currentResponsesRef.current.set(mid, (currentResponsesRef.current.get(mid) ?? '') + chunk);
          setMessages(prev => prev.map(m =>
            m.id === `${sessionId}:${mid}` ? { ...m, content: m.content + chunk } : m
          ));
        }),
        listen(`stream:done:${sessionId}:${mid}`, () => markDone(mid)),
        listen(`stream:error:${sessionId}:${mid}`, (event: any) => {
          const err: string = event.payload?.error ?? 'Unknown error';
          setMessages(prev => prev.map(m =>
            m.id === `${sessionId}:${mid}` ? { ...m, streaming: false, content: m.content || `Error: ${err}` } : m
          ));
          markDone(mid);
        }),
      ]);

      // Cleanup listeners when component unmounts or session changes
      const cleanup = () => unlisteners.forEach(p => p.then(f => f()));
      setTimeout(cleanup, 5 * 60 * 1000); // auto-cleanup after 5m
    } catch (e) {
      historyRef.current.pop();
      console.error('Brain send failed:', e);
      setIsExecuting(false);
    }
  };

  const handleCancel = async () => {
    autoContinueRef.current = false;
    setAutoContinue(false);
    const sid = activeSessionIdRef.current;
    if (sid) {
      try { await invoke('cancel_prompt', { sessionId: sid }); } catch {}
    }
    setIsExecuting(false);
    activeSessionIdRef.current = null;
  };

  const toggleModel = (id: string) => {
    setSelectedModelIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) { if (next.size > 1) next.delete(id); }
      else next.add(id);
      return next;
    });
  };

  const contextLines = contextSnap
    ? contextSnap.split('\n').filter(l => l.startsWith('['))
    : [];

  const hasMultiModel = activeModelIds.length >= 2;
  const hasMessages = messages.length > 0;

  return (
    <div className="brain-overlay" style={{ pointerEvents: isOpen ? 'all' : 'none' }}>
      {/* Backdrop */}
      {isOpen && (
        <div
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.35)', zIndex: 200 }}
          onClick={onClose}
        />
      )}

      <div className={`brain-panel${isOpen ? ' brain-panel--open' : ''}`}>
        {/* Header */}
        <div className="brain-panel-header">
          <div className="brain-panel-title">
            <span className="brain-pulse" />
            {t('brain.title', 'Central Brain')}
          </div>
          <button className="brain-panel-close" onClick={onClose} title={t('brain.close', 'Close')}>✕</button>
        </div>

        {/* Model selector */}
        <div className="brain-model-row">
          <span className="brain-model-label">{t('brain.models', 'Models')}</span>
          {allModels.map(m => (
            <button
              key={m.id}
              onClick={() => toggleModel(m.id)}
              style={{
                background: selectedModelIds.has(m.id) ? 'rgba(139,92,246,0.2)' : 'rgba(255,255,255,0.05)',
                border: `1px solid ${selectedModelIds.has(m.id) ? 'rgba(139,92,246,0.5)' : 'rgba(255,255,255,0.1)'}`,
                borderRadius: '6px',
                color: selectedModelIds.has(m.id) ? '#c4b5fd' : '#9ca3af',
                fontSize: '0.72rem',
                fontWeight: 600,
                padding: '0.2rem 0.5rem',
                cursor: 'pointer',
                transition: 'all 0.15s',
              }}
            >
              {m.display_name}
            </button>
          ))}
        </div>

        {/* Tab context summary */}
        {contextLines.length > 0 && (
          <div className="brain-context-section">
            <button className="brain-context-toggle" onClick={() => setContextOpen(v => !v)}>
              <span>{t('brain.appContext', 'App Context')} ({contextLines.length} {t('brain.tabs', 'tabs')})</span>
              <span>{contextOpen ? '▲' : '▼'}</span>
            </button>
            {contextOpen && (
              <div className="brain-context-body">
                {contextLines.map((line, i) => {
                  const m = line.match(/^\[([^\]]+)\]:\s*(.*)$/);
                  return m ? (
                    <div key={i} className="brain-context-chip">
                      <span className="brain-context-tab">{m[1]}</span>
                      <span className="brain-context-summary">{m[2]}</span>
                    </div>
                  ) : null;
                })}
              </div>
            )}
          </div>
        )}

        {/* Messages */}
        <div className="brain-messages" ref={scrollRef}>
          {messages.length === 0 ? (
            <div style={{ color: '#6b7280', fontSize: '0.82rem', padding: '1rem 0', textAlign: 'center', lineHeight: 1.6 }}>
              <div style={{ fontSize: '1.8rem', marginBottom: '0.5rem', opacity: 0.4 }}>🧠</div>
              <div>{t('brain.awarenessMsg', 'I have awareness of all tabs.')}</div>
              <div style={{ marginTop: '0.3rem' }}>{t('brain.orchestrateMsg', 'Ask me to plan, orchestrate, or coordinate across Chat, IDE, Music, and Voice.')}</div>
            </div>
          ) : (
            messages.map(msg => (
              <div key={msg.id} className={`brain-msg brain-msg--${msg.role}`}>
                <div className="brain-msg-label">
                  {msg.role === 'user' ? t('brain.you', 'You') : msg.modelName ?? t('brain.brain', 'Brain')}
                </div>
                <div className="brain-msg-body">
                  {stripActionTags(msg.content)}
                  {msg.streaming && <span className="brain-cursor" />}
                </div>
                {msg.actions && msg.actions.length > 0 && (
                  <div className="brain-actions-row">
                    {msg.actions.map((a, i) => (
                      <button
                        key={i}
                        className="brain-action-chip"
                        onClick={() => handleFireAction(a.action)}
                      >
                        {a.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))
          )}
        </div>

        {/* Input */}
        <div className="brain-input-area">
          <textarea
            className="brain-textarea"
            rows={3}
            placeholder={t('brain.inputPlaceholder', 'Ask the Brain to plan, orchestrate, or coordinate across tabs...')}
            value={inputText}
            onChange={e => setInputText(e.target.value)}
            disabled={isExecuting}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSend(); } }}
          />
          <div className="brain-controls">
            {isExecuting ? (
              <button className="brain-btn-stop" onClick={handleCancel}>■ {t('brain.stop', 'Stop')}</button>
            ) : (
              <>
                {hasMessages && hasMultiModel && (
                  <>
                    <button className="brain-btn-continue" onClick={handleContinue} title={t('brain.continueTitle', 'Continue the conversation')}>
                      {t('brain.continue', 'Continue →')}
                    </button>
                    <button
                      className={`brain-btn-auto${autoContinue ? ' brain-btn-auto--on' : ''}`}
                      onClick={toggleAutoContinue}
                    >
                      <span className={`brain-auto-dot${autoContinue ? ' brain-auto-dot--on' : ''}`} />
                      {t('brain.auto', 'Auto')} {autoContinue ? t('brain.on', 'ON') : t('brain.off', 'OFF')}
                    </button>
                  </>
                )}
                <button
                  className="brain-btn-send"
                  onClick={handleSend}
                  disabled={!inputText.trim() || activeModelIds.length === 0}
                >
                  {t('brain.send', 'Send')}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
