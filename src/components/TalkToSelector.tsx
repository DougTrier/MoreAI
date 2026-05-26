// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.
//
// TalkToSelector.tsx — "Talk TO:" brain selector
// ================================================
// Standalone component rendered in the app header below the token meters.
// Manages its own state; calls dugbee_brain_set_default on selection.

import { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { invoke } from '@tauri-apps/api/core';
import './TalkToSelector.css';

interface TalkToEntry {
  id: string;
  label: string;
  icon: string;
  group: string;
  available: boolean;
  recommended: boolean;
  hint: string;
}

export default function TalkToSelector() {
  const [list, setList]         = useState<TalkToEntry[]>([]);
  const [open, setOpen]         = useState(false);
  const [active, setActive]     = useState<string>('');
  const [loading, setLoading]   = useState(false);
  const [menuPos, setMenuPos]   = useState({ top: 0, left: 0 });
  const wrapRef = useRef<HTMLDivElement>(null);
  const btnRef  = useRef<HTMLButtonElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await invoke<TalkToEntry[]>('dugbee_get_talk_to_list');
      setList(data);
      const saved = (() => { try { return localStorage.getItem('bee_talk_to_active') ?? ''; } catch { return ''; } })();
      const first = data.find(e => e.available);
      setActive(saved && data.some(e => e.id === saved) ? saved : (first?.id ?? ''));
    } catch (e) {
      console.error('[TalkTo] load failed', e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // Close on outside click
  useEffect(() => {
    if (!open) return;
    const tid = setTimeout(() => {
      const handler = (e: MouseEvent) => {
        const t = e.target as Node;
        if (wrapRef.current?.contains(t)) return;
        if (document.querySelector('.tts-menu')?.contains(t)) return;
        setOpen(false);
      };
      document.addEventListener('mousedown', handler);
      return () => document.removeEventListener('mousedown', handler);
    }, 50);
    return () => clearTimeout(tid);
  }, [open]);

  const select = useCallback(async (entry: TalkToEntry) => {
    if (!entry.available) return;
    setActive(entry.id);
    setOpen(false);
    try { localStorage.setItem('bee_talk_to_active', entry.id); } catch {}

    let brainArg: Record<string, unknown>;
    if (entry.id === 'bitnet') {
      brainArg = { BitNet: { model: 'bitnet' } };
    } else if (entry.id.startsWith('ollama_')) {
      const model = entry.id.slice('ollama_'.length).replace(/_(\d)/, ':$1');
      brainArg = { Ollama: { model } };
    } else if (entry.id === 'anthropic_api') {
      brainArg = { Anthropic: { model: 'claude-sonnet-4-6' } };
    } else if (entry.id === 'openai_api') {
      brainArg = { OpenAI: { model: 'gpt-4o' } };
    } else if (entry.id === 'openrouter_api') {
      brainArg = { OpenAI: { model: 'openrouter' } };
    } else if (entry.group === 'api') {
      brainArg = { DesktopBridge: { app: entry.id } };
    } else {
      brainArg = { BitNet: { model: 'bitnet' } };
    }

    try {
      await invoke('dugbee_brain_set_default', { brain: brainArg });
      await invoke('dugbee_brain_set_auto_escalate', { enabled: true, threshold: 0.65 });
    } catch (e) {
      console.error('[TalkTo] set brain failed', e);
    }
  }, []);

  const activeEntry = list.find(e => e.id === active);

  const localEntries = list.filter(e => e.group === 'local');
  const apiEntries   = list.filter(e => e.group === 'api');

  return (
    <div className="tts-wrap" ref={wrapRef}>
      <span className="tts-label">Talk TO:</span>
      <button
        ref={btnRef}
        className={`tts-btn${open ? ' tts-btn--open' : ''}`}
        onClick={() => {
          if (!open) {
            const r = btnRef.current?.getBoundingClientRect();
            if (r) setMenuPos({ top: r.bottom + 4, left: r.left });
            if (!list.length) load();
          }
          setOpen(v => !v);
        }}
        title={activeEntry ? `Active: ${activeEntry.label}` : 'Choose who to talk to'}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <span className="tts-icon">{activeEntry?.icon ?? '🤖'}</span>
        <span className="tts-name">{activeEntry?.label ?? (loading ? 'Scanning…' : 'Choose…')}</span>
        <span className="tts-chevron">{open ? '▲' : '▼'}</span>
      </button>

      {open && createPortal(
        <div
          className="tts-menu"
          style={{ position: 'fixed', top: menuPos.top, left: menuPos.left, zIndex: 2147483647 }}
          role="listbox"
        >
          {localEntries.length > 0 && (
            <div className="tts-group-label">— LOCAL —</div>
          )}
          {localEntries.map(e => (
            <button
              key={e.id}
              className={['tts-item', e.id === active ? 'tts-item--active' : '', !e.available ? 'tts-item--dim' : '', e.recommended ? 'tts-item--rec' : ''].join(' ')}
              onClick={() => select(e)}
              title={e.hint}
              disabled={!e.available}
              role="option"
              aria-selected={e.id === active}
            >
              <span className="tts-item-icon">{e.icon}</span>
              <span className="tts-item-label">{e.label}</span>
              {e.recommended && <span className="tts-badge">★ Best fit</span>}
              {e.id === active && <span className="tts-check">✓</span>}
            </button>
          ))}

          {apiEntries.length > 0 && (
            <div className="tts-group-label">— CLOUD —</div>
          )}
          {apiEntries.map(e => (
            <button
              key={e.id}
              className={['tts-item', e.id === active ? 'tts-item--active' : '', !e.available ? 'tts-item--dim' : ''].join(' ')}
              onClick={() => select(e)}
              title={e.available ? e.hint : 'Add API key in Settings'}
              disabled={!e.available}
              role="option"
              aria-selected={e.id === active}
            >
              <span className="tts-item-icon">{e.icon}</span>
              <span className="tts-item-label">{e.label}</span>
              {!e.available && <span className="tts-lock">🔒</span>}
              {e.id === active && <span className="tts-check">✓</span>}
            </button>
          ))}

          <div className="tts-footer">
            <button className="tts-refresh" onClick={load} disabled={loading}>
              {loading ? 'Scanning…' : '↻ Refresh'}
            </button>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}
