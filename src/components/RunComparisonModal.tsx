import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { SessionRecord, SessionResponseRecord } from '../types/engine';
import { useTranslation } from '../i18n';

interface RunComparisonModalProps {
  isOpen: boolean;
  onClose: () => void;
  convIdA: string | null;
  convIdB: string | null;
}

interface HistoricalTurn {
  sessionId: string;
  userMessage: string;
  responses: SessionResponseRecord[];
}

export default function RunComparisonModal({ isOpen, onClose, convIdA, convIdB }: RunComparisonModalProps) {
  const { t } = useTranslation();
  const [loading, setLoading] = useState(false);
  const [turnsA, setTurnsA] = useState<HistoricalTurn[]>([]);
  const [turnsB, setTurnsB] = useState<HistoricalTurn[]>([]);
  const [promptA, setPromptA] = useState('');
  const [promptB, setPromptB] = useState('');

  useEffect(() => {
    if (!isOpen || !convIdA || !convIdB) return;
    const load = async () => {
      setLoading(true);
      try {
        const fetchTurns = async (cId: string) => {
          const sessionList = await invoke<SessionRecord[]>('get_conversation_sessions', { conversationId: cId });
          const built: HistoricalTurn[] = [];
          for (const session of sessionList) {
            const responses = await invoke<SessionResponseRecord[]>('get_session_responses', { sessionId: session.id });
            built.push({ sessionId: session.id, userMessage: session.prompt, responses });
          }
          return built;
        };
        const [a, b] = await Promise.all([fetchTurns(convIdA), fetchTurns(convIdB)]);
        setTurnsA(a);
        setTurnsB(b);
        setPromptA(a[0]?.userMessage || 'Empty');
        setPromptB(b[0]?.userMessage || 'Empty');
      } catch (e) {
        console.error(e);
      } finally {
        setLoading(false);
      }
    };
    load();
  }, [isOpen, convIdA, convIdB]);

  if (!isOpen) return null;

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.6)' }} onClick={onClose} />
      <div style={{ position: 'relative', background: '#1e1e2e', width: '90vw', height: '90vh', borderRadius: 12, display: 'flex', flexDirection: 'column', border: '1px solid rgba(255,255,255,0.1)' }}>
        <div style={{ padding: '1rem', borderBottom: '1px solid rgba(255,255,255,0.1)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2 style={{ margin: 0, fontSize: '1.2rem' }}>{t('runcomp.title', 'Differential Run Comparison')}</h2>
          <button onClick={onClose} style={{ background: 'transparent', border: 'none', color: '#fff', cursor: 'pointer', fontSize: '1.5rem' }}>✕</button>
        </div>
        
        {loading ? (
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#9ca3af' }}>{t('runcomp.loading', 'Loading comparison...')}</div>
        ) : (
          <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>
            {/* Left Run */}
            <div style={{ flex: 1, overflowY: 'auto', padding: '1rem', borderRight: '1px solid rgba(255,255,255,0.1)' }}>
              <div style={{ marginBottom: '1rem', padding: '0.5rem', background: 'rgba(0,0,0,0.2)', borderRadius: 6 }}>
                <strong>{t('runcomp.run_a_prompt', 'Run A Prompt:')}</strong> {promptA}
              </div>
              {turnsA.map((turn, i) => (
                <div key={i} style={{ marginBottom: '2rem' }}>
                  <div style={{ color: '#8b5cf6', marginBottom: '0.5rem' }}><strong>{t('runcomp.turn', 'Turn')} {i+1}</strong></div>
                  {turn.responses.map(r => (
                    <div key={r.model_id} style={{ marginBottom: '1rem', background: 'rgba(255,255,255,0.02)', padding: '1rem', borderRadius: 8 }}>
                      <div style={{ fontSize: '0.8rem', color: '#9ca3af', marginBottom: '0.5rem' }}>{r.model_id}</div>
                      <pre style={{ margin: 0, whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: '0.9rem' }}>{r.content}</pre>
                    </div>
                  ))}
                </div>
              ))}
            </div>

            {/* Right Run */}
            <div style={{ flex: 1, overflowY: 'auto', padding: '1rem' }}>
              <div style={{ marginBottom: '1rem', padding: '0.5rem', background: 'rgba(0,0,0,0.2)', borderRadius: 6 }}>
                <strong>{t('runcomp.run_b_prompt', 'Run B Prompt:')}</strong> {promptB}
              </div>
              {turnsB.map((turn, i) => (
                <div key={i} style={{ marginBottom: '2rem' }}>
                  <div style={{ color: '#06b6d4', marginBottom: '0.5rem' }}><strong>{t('runcomp.turn', 'Turn')} {i+1}</strong></div>
                  {turn.responses.map(r => (
                    <div key={r.model_id} style={{ marginBottom: '1rem', background: 'rgba(255,255,255,0.02)', padding: '1rem', borderRadius: 8 }}>
                      <div style={{ fontSize: '0.8rem', color: '#9ca3af', marginBottom: '0.5rem' }}>{r.model_id}</div>
                      <pre style={{ margin: 0, whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: '0.9rem' }}>{r.content}</pre>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
