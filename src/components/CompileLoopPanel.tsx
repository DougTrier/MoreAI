// Intentionally retained: dormant component pending future phase.
// Copyright � 2026 Doug Trier / Trier OS. All Rights Reserved.

import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useTranslation } from '../i18n';

export interface CompileResult {
  passed: boolean;
  rounds: number;
  max_rounds: number;
  errors: string[];
  final_diff: string;
}

export interface CompileLoopStatus {
  session_id: string;
  is_running: boolean;
  current_round: number;
  max_rounds: number;
}

export default function CompileLoopPanel() {
  const { t } = useTranslation();
  const [sessionId, setSessionId] = useState('test-agent-123');
  const [changedFilesStr, setChangedFilesStr] = useState('src/App.tsx, src-tauri/src/main.rs');
  const [maxRetries, setMaxRetries] = useState(3);
  const [isRunning, setIsRunning] = useState(false);
  const [lastResult, setLastResult] = useState<CompileResult | null>(null);

  useEffect(() => {
    const unlisten = listen<CompileResult>('compile_loop:result', (event) => {
      setLastResult(event.payload);
      setIsRunning(false);
    });

    return () => {
      unlisten.then(fn => fn());
    };
  }, []);

  const runLoop = async () => {
    setIsRunning(true);
    setLastResult(null);
    try {
      const files = changedFilesStr.split(',').map(f => f.trim()).filter(f => f);
      const result = await invoke<CompileResult>('run_compile_loop', {
        changedFiles: files,
        agentSessionId: sessionId,
        maxRetries: maxRetries > 0 ? maxRetries : null
      });
      setLastResult(result);
    } catch (e) {
      alert(`Compile loop error: ${e}`);
    } finally {
      setIsRunning(false);
    }
  };

  return (
    <div style={{ padding: '20px', color: 'var(--color-text-primary)' }}>
      <h2>{t('compileLoop.title', 'Auto Compile/Test Loop')}</h2>
      
      <div style={{ background: 'var(--color-bg-elevated)', padding: '15px', borderRadius: '8px', marginBottom: '20px' }}>
        <div style={{ marginBottom: '10px' }}>
          <label htmlFor="cl-session-id" style={{ display: 'block', marginBottom: '5px' }}>{t('compileLoop.sessionId', 'Session ID')}:</label>
          <input id="cl-session-id" name="cl-session-id" value={sessionId} onChange={e => setSessionId(e.target.value)} style={{ width: '100%', padding: '8px', background: 'var(--color-bg-input)', color: 'white', border: '1px solid var(--color-border)' }} />
        </div>
        <div style={{ marginBottom: '10px' }}>
          <label htmlFor="cl-changed-files" style={{ display: 'block', marginBottom: '5px' }}>{t('compileLoop.changedFiles', 'Changed Files (comma separated)')}:</label>
          <input id="cl-changed-files" name="cl-changed-files" value={changedFilesStr} onChange={e => setChangedFilesStr(e.target.value)} style={{ width: '100%', padding: '8px', background: 'var(--color-bg-input)', color: 'white', border: '1px solid var(--color-border)' }} />
        </div>
        <div style={{ marginBottom: '15px' }}>
          <label htmlFor="cl-max-retries" style={{ display: 'block', marginBottom: '5px' }}>{t('compileLoop.maxRetries', 'Max Retries')}:</label>
          <input id="cl-max-retries" name="cl-max-retries" type="number" value={maxRetries} onChange={e => setMaxRetries(Number(e.target.value))} style={{ width: '100px', padding: '8px', background: 'var(--color-bg-input)', color: 'white', border: '1px solid var(--color-border)' }} />
        </div>
        <button 
          onClick={runLoop} 
          disabled={isRunning}
          style={{ padding: '8px 16px', background: 'var(--color-accent)', color: 'white', border: 'none', borderRadius: '4px', cursor: isRunning ? 'wait' : 'pointer' }}
        >
          {isRunning ? t('compileLoop.running', 'Running Checks...') : t('compileLoop.run', 'Run Compile Loop')}
        </button>
      </div>

      {lastResult && (
        <div style={{ background: 'var(--color-bg-elevated)', padding: '15px', borderRadius: '8px' }}>
          <h3>{t('compileLoop.results', 'Results')}</h3>
          <div style={{ marginBottom: '10px' }}>
            <span style={{ padding: '4px 8px', borderRadius: '4px', background: lastResult.passed ? 'green' : 'red', color: 'white' }}>
              {lastResult.passed ? t('compileLoop.passed', 'PASSED') : t('compileLoop.failed', 'FAILED')}
            </span>
            <span style={{ marginLeft: '10px', color: 'var(--color-text-dim)' }}>{t('compileLoop.rounds', 'Rounds')}: {lastResult.rounds} / {lastResult.max_rounds}</span>
          </div>
          
          {!lastResult.passed && lastResult.errors.length > 0 && (
            <div style={{ marginTop: '15px' }}>
              <h4>{t('compileLoop.errors', 'Errors')}</h4>
              {lastResult.errors.map((err, i) => (
                <pre key={i} style={{ background: 'rgba(255,0,0,0.1)', padding: '10px', borderRadius: '4px', overflowX: 'auto', border: '1px solid rgba(255,0,0,0.3)', whiteSpace: 'pre-wrap' }}>
                  {err}
                </pre>
              ))}
            </div>
          )}
          
          {!lastResult.passed && lastResult.final_diff && (
            <div style={{ marginTop: '15px' }}>
              <h4>{t('compileLoop.diffCaused', 'Diff that caused it')}</h4>
              <pre style={{ background: 'rgba(255,255,255,0.05)', padding: '10px', borderRadius: '4px', overflowX: 'auto', whiteSpace: 'pre-wrap' }}>
                {lastResult.final_diff}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
