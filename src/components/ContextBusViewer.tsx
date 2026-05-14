// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import React, { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import './ContextBusViewer.css';
import { useTranslation } from '../i18n';

interface ContextBusMessage {
  id: string;
  source_system: string;
  message_type: string;
  content: any;
  relevance_tags: string[];
  session_id?: string;
  ttl_hours: number;
  created_at: string;
}

export const ContextBusViewer: React.FC = () => {
  const { t } = useTranslation();
  const [messages, setMessages] = useState<ContextBusMessage[]>([]);

  useEffect(() => {
    let mounted = true;
    const fetchFeed = async () => {
      try {
        const feed = await invoke<ContextBusMessage[]>('get_context_bus_feed', { limit: 50 });
        if (mounted) setMessages(feed);
      } catch (err) {
        console.error('Failed to fetch context bus feed:', err);
      }
    };

    fetchFeed();

    const unlisten = listen<any>('context_bus:message', (_event) => {
      if (!mounted) return;
      fetchFeed(); // Refresh the feed when a new message is emitted
    });

    return () => {
      mounted = false;
      unlisten.then(f => f());
    };
  }, []);

  return (
    <div className="context-bus-viewer">
      <div className="cb-header">
        <div className="cb-title">
          <span>🚌</span> {t('ctxbus.title', 'Context Bus Live Feed')}
        </div>
        <div className="cb-count">{messages.length} {t('ctxbus.messages', 'messages')}</div>
      </div>
      <div className="cb-feed">
        {messages.length === 0 ? (
          <div className="cb-empty">{t('ctxbus.no_messages', 'No messages on the bus yet.')}</div>
        ) : (
          messages.map(msg => (
            <div key={msg.id} className="cb-message">
              <div className="cb-message-header">
                <div className="cb-badges">
                  <span className="cb-badge source">{msg.source_system}</span>
                  <span className="cb-badge type">{msg.message_type}</span>
                </div>
                <div className="cb-time">{new Date(msg.created_at).toLocaleTimeString()}</div>
              </div>
              <div className="cb-content">
                {typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content, null, 2)}
              </div>
              {msg.relevance_tags && msg.relevance_tags.length > 0 && (
                <div className="cb-tags">
                  {msg.relevance_tags.map((tag, idx) => (
                    <span key={idx} className="cb-tag">#{tag}</span>
                  ))}
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
};

export default ContextBusViewer;

