// Intentionally retained: dormant component pending future phase.
// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

import React, { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from '../i18n';
import './P2PMergeWorkspace.css';

interface MergeConflict {
  file_path: string;
  mine_content: string;
  theirs_content: string;
  common_content: string;
}

interface MergeSession {
  session_id: string;  // opaque server-issued ID — never supply raw paths
  conflicts: MergeConflict[];
}

export const P2PMergeWorkspace: React.FC = () => {
  const { t: _t } = useTranslation();
  const [session, setSession] = useState<MergeSession | null>(null);
  const [activeConflictIdx, setActiveConflictIdx] = useState<number>(0);
  const [resolvedContent, setResolvedContent] = useState<Record<string, string>>({});
  const [aiSuggestion, setAiSuggestion] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  
  // For Phase 5 simulation
  useEffect(() => {
    startSession();
  }, []);

  const startSession = async () => {
    try {
      const res = await invoke<MergeSession>('start_merge_session', {
        snapshotId: 'dummy_snapshot',
        myLocalPath: 'dummy_local',
        theirLocalPath: 'dummy_their',
      });
      setSession(res);
      // Pre-fill resolutions with common content
      const initialResolutions: Record<string, string> = {};
      res.conflicts.forEach(c => {
        initialResolutions[c.file_path] = c.common_content;
      });
      setResolvedContent(initialResolutions);
    } catch (e: any) {
      setError(String(e));
    }
  };

  const handleResolve = async (content: string) => {
    if (!session) return;
    const conflict = session.conflicts[activeConflictIdx];
    
    try {
      await invoke('apply_merge_resolution', {
        sessionId: session.session_id,
        filePath: conflict.file_path,
        resolvedContent: content,
      });
      setResolvedContent(prev => ({ ...prev, [conflict.file_path]: content }));
      setAiSuggestion(null);
    } catch (e: any) {
      setError(String(e));
    }
  };

  const askAi = () => {
    // Simulated AI reasoning
    setAiSuggestion("The peer changed the greeting destination while you changed the formatting. I suggest combining them: println!(\"Hello from peer in my branch!\");");
  };

  const finalize = async () => {
    if (!session) return;
    try {
      await invoke('finalize_merge', {
        sessionId: session.session_id,
      });
      alert('Merge Finalized! Our Branch synced to local.');
    } catch (e: any) {
      setError(String(e));
    }
  };

  if (error) {
    return <div className="p2p-merge-workspace"><div className="error">{error}</div></div>;
  }

  if (!session) {
    return <div className="p2p-merge-workspace">Loading merge session...</div>;
  }

  const activeConflict = session.conflicts[activeConflictIdx];
  const currentResolution = resolvedContent[activeConflict.file_path] || '';

  return (
    <div className="p2p-merge-workspace">
      <header className="merge-header">
        <h2>AI-Assisted Branch Merge</h2>
        <div className="merge-actions">
          <button onClick={finalize}>Finalize Merge</button>
        </div>
      </header>

      <div className="merge-content">
        <aside className="merge-sidebar">
          <h3>Conflicts</h3>
          <ul className="conflict-list">
            {session.conflicts.map((c, i) => (
              <li
                key={c.file_path}
                className={`conflict-item ${i === activeConflictIdx ? 'active' : ''}`}
                onClick={() => { setActiveConflictIdx(i); setAiSuggestion(null); }}
              >
                {c.file_path}
              </li>
            ))}
          </ul>
        </aside>

        <main className="merge-main">
          <div className="merge-panels">
            {/* My Branch */}
            <div className="merge-panel mine">
              <h3>My Branch</h3>
              <pre>{activeConflict.mine_content}</pre>
              <div className="resolution-actions">
                <button className="btn-mine" onClick={() => handleResolve(activeConflict.mine_content)}>
                  Accept Mine
                </button>
              </div>
            </div>

            {/* Their Branch */}
            <div className="merge-panel theirs">
              <h3>Their Branch</h3>
              <pre>{activeConflict.theirs_content}</pre>
              <div className="resolution-actions">
                <button className="btn-theirs" onClick={() => handleResolve(activeConflict.theirs_content)}>
                  Accept Theirs
                </button>
              </div>
            </div>
          </div>

          {/* AI Suggestion */}
          {aiSuggestion && (
            <div className="ai-suggestion">
              <strong>🤖 AI Suggestion:</strong> {aiSuggestion}
              <div style={{ marginTop: '0.5rem' }}>
                <button 
                  className="btn-ai"
                  onClick={() => handleResolve('println!("Hello from peer in my branch!");')}
                  style={{ padding: '0.4rem 0.8rem', background: 'var(--color-accent)', color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer' }}
                >
                  Accept AI Resolution
                </button>
              </div>
            </div>
          )}

          {/* Our Branch */}
          <div className="merge-panel our" style={{ flex: '1 1 50%' }}>
            <h3>Our Branch (Final)</h3>
            <textarea
              value={currentResolution}
              onChange={(e) => handleResolve(e.target.value)}
            />
            <div className="resolution-actions" style={{ justifyContent: 'center' }}>
              <button className="btn-ai" onClick={askAi}>✨ Ask AI to Resolve</button>
            </div>
          </div>
        </main>
      </div>
    </div>
  );
};
