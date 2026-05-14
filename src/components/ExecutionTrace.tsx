// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * ExecutionTrace.tsx — Debug Drawer for Engine Telemetry
 * ========================================================
 * A collapsible drawer that sits at the bottom of the workspace.
 * Displays real-time raw errors, chunk counts, and model status.
 */

import { useState, useEffect, useRef } from 'react';
import { listen } from '@tauri-apps/api/event';
import type { StreamChunkPayload, StreamDonePayload, StreamErrorPayload } from '../types/engine';
import { useTranslation } from '../i18n';
import './ExecutionTrace.css';

interface TraceLog {
  id: string;
  timestamp: string;
  modelId: string;
  type: 'chunk' | 'done' | 'error' | 'trace';
  message: string;
}

export default function ExecutionTrace() {
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  const [logs, setLogs] = useState<TraceLog[]>([]);
  const logEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const unlistenChunk = listen<StreamChunkPayload>('stream:chunk', (e) => {
      setLogs(prev => [...prev, {
        id: Math.random().toString(),
        timestamp: e.payload.timestamp,
        modelId: e.payload.model_id,
        type: 'chunk' as const,
        message: `[CHUNK] length: ${e.payload.chunk.length}`
      }].slice(-100)); // Keep last 100
    });

    const unlistenDone = listen<StreamDonePayload>('stream:done', (e) => {
      setLogs(prev => [...prev, {
        id: Math.random().toString(),
        timestamp: e.payload.timestamp,
        modelId: e.payload.model_id,
        type: 'done' as const,
        message: `[DONE] Stream completed.`
      }]);
    });

    const unlistenError = listen<StreamErrorPayload>('stream:error', (e) => {
      setLogs(prev => [...prev, {
        id: Math.random().toString(),
        timestamp: e.payload.timestamp,
        modelId: e.payload.model_id,
        type: 'error' as const,
        message: `[ERROR] ${e.payload.error}`
      }]);
    });

    const unlistenTrace = listen<any>('stream:trace', (e) => {
      setLogs(prev => [...prev, {
        id: Math.random().toString(),
        timestamp: e.payload.timestamp || new Date().toISOString(),
        modelId: 'SYSTEM',
        type: 'trace' as const,
        message: `[TRACE] ${e.payload.message}`
      }]);
    });

    return () => {
      unlistenChunk.then(f => f());
      unlistenDone.then(f => f());
      unlistenError.then(f => f());
      unlistenTrace.then(f => f());
    };
  }, []);

  useEffect(() => {
    if (isOpen && logEndRef.current) {
      logEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [logs, isOpen]);

  return (
    <div className={`execution-trace ${isOpen ? 'open' : 'closed'}`}>
      <div className="trace-header" onClick={() => setIsOpen(!isOpen)}>
        <span className="trace-title">{t('extrace.title', 'Execution Trace')}</span>
        <span className="trace-toggle">{isOpen ? '▼' : '▲'}</span>
      </div>
      {isOpen && (
        <div className="trace-content">
          {logs.length === 0 ? (
            <div className="trace-empty">{t('extrace.empty', 'No trace events yet.')}</div>
          ) : (
            <ul className="trace-log-list">
              {logs.map(log => (
                <li key={log.id} className={`trace-log-item trace-log-${log.type}`}>
                  <span className="log-time">{new Date(log.timestamp).toLocaleTimeString()}</span>
                  <span className="log-model">{log.modelId.substring(0, 8)}...</span>
                  <span className="log-msg">{log.message}</span>
                </li>
              ))}
              <div ref={logEndRef} />
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
